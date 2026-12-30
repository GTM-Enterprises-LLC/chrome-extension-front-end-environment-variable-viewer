'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { publish } = require('../../scripts/publish-cws.js');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ENV = {
  CWS_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: 'ci@proj.iam.gserviceaccount.com', private_key: privateKey }),
  CWS_PUBLISHER_ID: 'pub-123',
  CWS_ITEM_ID: 'abcdefghijklmnopabcdefghijklmnop',
};
const NOW = 1767000000000;
const UPLOAD_URL =
  'https://chromewebstore.googleapis.com/upload/v2/publishers/pub-123/items/abcdefghijklmnopabcdefghijklmnop:upload';
const PUBLISH_URL =
  'https://chromewebstore.googleapis.com/v2/publishers/pub-123/items/abcdefghijklmnopabcdefghijklmnop:publish';
const STATUS_URL =
  'https://chromewebstore.googleapis.com/v2/publishers/pub-123/items/abcdefghijklmnopabcdefghijklmnop:fetchStatus';

function zipFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envvars-cws-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'envvars-9.9.9.zip');
  fs.writeFileSync(file, Buffer.from('PK fake zip bytes'));
  return file;
}

const reply = (status, json) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) });

// A fake Google: answers by URL from `routes` (a response, or a list consumed in order) and records calls.
function fakeGoogle(routes) {
  const calls = [];
  const queues = Object.fromEntries(Object.entries(routes).map(([url, r]) => [url, [].concat(r)]));
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const queue = queues[url];
    if (!queue || queue.length === 0) throw new Error(`unexpected request: ${url}`);
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  return { calls, fetch };
}

const okRoutes = (overrides = {}) => ({
  'https://oauth2.googleapis.com/token': reply(200, { access_token: 'tok-1', expires_in: 3600 }),
  [UPLOAD_URL]: reply(200, { itemId: ENV.CWS_ITEM_ID, crxVersion: '9.9.9', uploadState: 'SUCCEEDED' }),
  [PUBLISH_URL]: reply(200, { itemId: ENV.CWS_ITEM_ID, state: 'PENDING_REVIEW' }),
  ...overrides,
});

function run(t, google, extra = {}) {
  return publish({
    zipPath: zipFixture(t),
    expectedVersion: '9.9.9',
    env: ENV,
    fetch: google.fetch,
    now: () => NOW,
    sleep: async () => {},
    ...extra,
  });
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

test('gets a token with a signed service-account JWT, uploads, then submits for review', async (t) => {
  const google = fakeGoogle(okRoutes());
  const result = await run(t, google);

  assert.deepEqual(google.calls.map((c) => c.url), ['https://oauth2.googleapis.com/token', UPLOAD_URL, PUBLISH_URL]);

  const tokenBody = new URLSearchParams(google.calls[0].body);
  assert.equal(google.calls[0].method, 'POST');
  assert.equal(tokenBody.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [header, claims, signature] = tokenBody.get('assertion').split('.');
  assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decode(claims), {
    iss: 'ci@proj.iam.gserviceaccount.com',
    scope: 'https://www.googleapis.com/auth/chromewebstore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1767000000,
    exp: 1767003600,
  });
  assert.ok(
    crypto.verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url')),
    'JWT signature does not verify'
  );

  assert.equal(google.calls[1].method, 'POST');
  assert.equal(google.calls[1].headers.Authorization, 'Bearer tok-1');
  assert.equal(Buffer.from(google.calls[1].body).toString(), 'PK fake zip bytes');

  assert.equal(google.calls[2].headers.Authorization, 'Bearer tok-1');
  assert.deepEqual(JSON.parse(google.calls[2].body), { publishType: 'DEFAULT_PUBLISH' });
  assert.deepEqual(result, { uploadState: 'SUCCEEDED', crxVersion: '9.9.9', state: 'PENDING_REVIEW', warnings: [] });
});

test('STAGED_PUBLISH is passed through to the publish call', async (t) => {
  const google = fakeGoogle(okRoutes({ [PUBLISH_URL]: reply(200, { state: 'PENDING_REVIEW' }) }));
  await run(t, google, { publishType: 'STAGED_PUBLISH' });
  assert.deepEqual(JSON.parse(google.calls[2].body), { publishType: 'STAGED_PUBLISH' });
});

test('NONE uploads the draft without submitting it', async (t) => {
  const google = fakeGoogle(okRoutes());
  const result = await run(t, google, { publishType: 'NONE' });
  assert.deepEqual(google.calls.map((c) => c.url), ['https://oauth2.googleapis.com/token', UPLOAD_URL]);
  assert.equal(result.state, 'UPLOADED_DRAFT');
});

test('polls fetchStatus while the upload is processing, then publishes', async (t) => {
  const google = fakeGoogle(
    okRoutes({
      [UPLOAD_URL]: reply(200, { uploadState: 'IN_PROGRESS' }),
      [STATUS_URL]: [reply(200, { lastAsyncUploadState: 'IN_PROGRESS' }), reply(200, { lastAsyncUploadState: 'SUCCEEDED' })],
    })
  );
  await run(t, google);
  assert.deepEqual(google.calls.map((c) => c.url), [
    'https://oauth2.googleapis.com/token',
    UPLOAD_URL,
    STATUS_URL,
    STATUS_URL,
    PUBLISH_URL,
  ]);
  assert.equal(google.calls[2].method, 'GET');
});

test('gives up when the upload is still processing after 5 minutes', async (t) => {
  let clock = NOW;
  const google = fakeGoogle(
    okRoutes({
      [UPLOAD_URL]: reply(200, { uploadState: 'IN_PROGRESS' }),
      [STATUS_URL]: reply(200, { lastAsyncUploadState: 'IN_PROGRESS' }),
    })
  );
  await assert.rejects(
    run(t, google, { now: () => clock, sleep: async (ms) => { clock += ms; } }),
    /still processing after 5 minutes/
  );
  // 5 minutes of polling every 5 seconds.
  assert.equal(google.calls.filter((c) => c.url === STATUS_URL).length, 60);
  assert.ok(!google.calls.some((c) => c.url === PUBLISH_URL));
});

test('a failed upload stops before publishing and does not echo the token', async (t) => {
  const google = fakeGoogle(okRoutes({ [UPLOAD_URL]: reply(200, { uploadState: 'FAILED' }) }));
  await assert.rejects(run(t, google), (err) => {
    assert.match(err.message, /Upload did not succeed \(state FAILED\)/);
    assert.ok(!err.message.includes('tok-1'));
    return true;
  });
  assert.ok(!google.calls.some((c) => c.url === PUBLISH_URL));
});

test('an HTTP error from the upload stops before publishing', async (t) => {
  const google = fakeGoogle(okRoutes({ [UPLOAD_URL]: reply(400, { error: { message: 'Version must be higher' } }) }));
  await assert.rejects(run(t, google), /Upload failed \(HTTP 400\).*Version must be higher/);
  assert.ok(!google.calls.some((c) => c.url === PUBLISH_URL));
});

test('refuses to publish when the store received a different version', async (t) => {
  const google = fakeGoogle(okRoutes({ [UPLOAD_URL]: reply(200, { uploadState: 'SUCCEEDED', crxVersion: '9.9.8' }) }));
  await assert.rejects(run(t, google), /received version 9\.9\.8, but this release is 9\.9\.9/);
  assert.ok(!google.calls.some((c) => c.url === PUBLISH_URL));
});

test('a token failure stops before uploading', async (t) => {
  const google = fakeGoogle(okRoutes({ 'https://oauth2.googleapis.com/token': reply(401, { error: 'invalid_grant' }) }));
  await assert.rejects(run(t, google), /Could not get an access token \(HTTP 401\).*invalid_grant/);
  assert.equal(google.calls.length, 1);
});

test('a publish error is reported', async (t) => {
  const google = fakeGoogle(okRoutes({ [PUBLISH_URL]: reply(409, { error: { message: 'Item is already in review' } }) }));
  await assert.rejects(run(t, google), /Publish failed \(HTTP 409\).*already in review/);
});

test('names every missing environment variable', async (t) => {
  const google = fakeGoogle(okRoutes());
  await assert.rejects(
    run(t, google, { env: { CWS_ITEM_ID: 'x' } }),
    /Missing environment variables: CWS_SERVICE_ACCOUNT_KEY, CWS_PUBLISHER_ID\./
  );
  assert.equal(google.calls.length, 0);
});

test('rejects an unknown publish type before calling Google', async (t) => {
  const google = fakeGoogle(okRoutes());
  await assert.rejects(run(t, google, { publishType: 'PUBLISH_NOW' }), /Unknown publish type "PUBLISH_NOW"/);
  assert.equal(google.calls.length, 0);
});
