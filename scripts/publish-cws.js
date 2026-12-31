#!/usr/bin/env node
/**
 * Uploads a release zip to the Chrome Web Store (API v2) and submits it for review.
 *
 *   CWS_SERVICE_ACCOUNT_KEY='<service account JSON key>' \
 *   CWS_PUBLISHER_ID=<publisher id> CWS_ITEM_ID=<extension id> \
 *     node scripts/publish-cws.js dist/envvars-3.6.0.zip [--publish-type TYPE]
 *
 * TYPE:
 *   DEFAULT_PUBLISH  goes live as soon as Google approves the review (default)
 *   STAGED_PUBLISH   after approval, waits until you press Publish in the dashboard
 *   NONE             uploads the draft only; submit it from the dashboard yourself
 *
 * Authenticates as a Google Cloud service account that has been added to the
 * publisher in the Chrome Web Store Developer Dashboard. See RELEASING.md.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const API = 'https://chromewebstore.googleapis.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const PUBLISH_TYPES = ['DEFAULT_PUBLISH', 'STAGED_PUBLISH', 'NONE'];
const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 5 * 60 * 1000;

class PublishError extends Error {}

function fail(message) {
  throw new PublishError(message);
}

const base64url = (data) => Buffer.from(data).toString('base64url');

/** A signed JWT asking Google for a Chrome Web Store access token (RS256). */
function createJwt(key, nowSeconds) {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = { iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(key.private_key);
  return `${unsigned}.${base64url(signature)}`;
}

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return { raw: text.slice(0, 500) };
  }
}

const describe = (json) => JSON.stringify(json).slice(0, 1000);

function readConfig(env) {
  const missing = ['CWS_SERVICE_ACCOUNT_KEY', 'CWS_PUBLISHER_ID', 'CWS_ITEM_ID'].filter((name) => !(env[name] || '').trim());
  if (missing.length > 0) fail(`Missing environment variables: ${missing.join(', ')}.`);
  let key;
  try {
    key = JSON.parse(env.CWS_SERVICE_ACCOUNT_KEY);
  } catch (_) {
    fail('CWS_SERVICE_ACCOUNT_KEY is not valid JSON. Paste the whole service account key file.');
  }
  if (!key.client_email || !key.private_key) {
    fail('CWS_SERVICE_ACCOUNT_KEY has no client_email or private_key. Use a service account JSON key.');
  }
  return { key, publisherId: env.CWS_PUBLISHER_ID.trim(), itemId: env.CWS_ITEM_ID.trim() };
}

/**
 * options: { zipPath, publishType, expectedVersion, env, fetch, now, sleep, log }
 * Resolves { uploadState, crxVersion, state, warnings }. Throws PublishError on any failure.
 */
async function publish(options) {
  const {
    zipPath,
    publishType = 'DEFAULT_PUBLISH',
    expectedVersion,
    env,
    fetch: fetchImpl = fetch,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = () => {},
  } = options;

  if (!PUBLISH_TYPES.includes(publishType)) {
    fail(`Unknown publish type "${publishType}". Use one of: ${PUBLISH_TYPES.join(', ')}.`);
  }
  const { key, publisherId, itemId } = readConfig(env);
  if (!zipPath || !fs.existsSync(zipPath)) fail(`Zip not found: ${zipPath}`);
  const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(itemId)}`;

  // 1. Access token from the service account.
  const tokenResponse = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createJwt(key, Math.floor(now() / 1000)),
    }).toString(),
  });
  const tokenJson = await readJson(tokenResponse);
  if (!tokenResponse.ok || !tokenJson.access_token) {
    fail(`Could not get an access token (HTTP ${tokenResponse.status}): ${describe(tokenJson)}`);
  }
  const auth = { Authorization: `Bearer ${tokenJson.access_token}` };

  // 2. Upload the zip.
  log(`Uploading ${path.basename(zipPath)}…`);
  const uploadResponse = await fetchImpl(`${API}/upload/v2/${itemPath}:upload`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/zip' },
    body: fs.readFileSync(zipPath),
  });
  const upload = await readJson(uploadResponse);
  if (!uploadResponse.ok) fail(`Upload failed (HTTP ${uploadResponse.status}): ${describe(upload)}`);

  let uploadState = upload.uploadState;
  if (uploadState === 'IN_PROGRESS') {
    const deadline = now() + POLL_TIMEOUT_MS;
    while (uploadState === 'IN_PROGRESS') {
      if (now() >= deadline) fail('Upload was still processing after 5 minutes. Check the Developer Dashboard.');
      await sleep(POLL_INTERVAL_MS);
      const statusResponse = await fetchImpl(`${API}/v2/${itemPath}:fetchStatus`, { method: 'GET', headers: auth });
      const status = await readJson(statusResponse);
      if (!statusResponse.ok) fail(`Status check failed (HTTP ${statusResponse.status}): ${describe(status)}`);
      uploadState = status.lastAsyncUploadState;
    }
  }
  if (uploadState !== 'SUCCEEDED') fail(`Upload did not succeed (state ${uploadState}): ${describe(upload)}`);
  if (expectedVersion && upload.crxVersion && upload.crxVersion !== expectedVersion) {
    fail(`The store received version ${upload.crxVersion}, but this release is ${expectedVersion}.`);
  }
  log(`Uploaded${upload.crxVersion ? ` version ${upload.crxVersion}` : ''}.`);

  if (publishType === 'NONE') {
    return { uploadState, crxVersion: upload.crxVersion, state: 'UPLOADED_DRAFT', warnings: [] };
  }

  // 3. Submit for review.
  const publishResponse = await fetchImpl(`${API}/v2/${itemPath}:publish`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publishType }),
  });
  const published = await readJson(publishResponse);
  if (!publishResponse.ok) fail(`Publish failed (HTTP ${publishResponse.status}): ${describe(published)}`);
  const warnings = (published.warningInfo && published.warningInfo.warnings) || [];
  return { uploadState, crxVersion: upload.crxVersion, state: published.state, warnings };
}

function parseArgs(argv) {
  const args = { zipPath: null, publishType: 'DEFAULT_PUBLISH' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--publish-type') args.publishType = argv[++i];
    else if (!args.zipPath) args.zipPath = argv[i];
    else fail(`Unexpected argument: ${argv[i]}`);
  }
  if (!args.zipPath) fail('Usage: node scripts/publish-cws.js <zip> [--publish-type DEFAULT_PUBLISH|STAGED_PUBLISH|NONE]');
  return args;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const expectedVersion = require('../manifest.json').version;
    const result = await publish({ ...args, expectedVersion, env: process.env, log: console.log });
    const lines = [
      `Chrome Web Store: version ${result.crxVersion || expectedVersion}, state ${result.state} (${args.publishType}).`,
      ...result.warnings.map((w) => `Warning: ${w.reason}: ${w.description}`),
    ];
    lines.forEach((line) => console.log(line));
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Chrome Web Store\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
    }
  } catch (err) {
    if (!(err instanceof PublishError)) throw err;
    console.error(`Publish failed: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { publish, createJwt, PublishError, API, TOKEN_URL, SCOPE };
