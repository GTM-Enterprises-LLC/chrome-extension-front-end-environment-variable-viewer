#!/usr/bin/env node
/**
 * Sends one sample of every analytics event to the GA4 validation endpoint
 * and prints Google's verdict. Events sent there never appear in reports.
 *
 *   GA_MEASUREMENT_ID=G-XXXXXXXXXX GA_API_SECRET=xxxxxxxx npm run analytics:validate
 *
 * The validation endpoint does not check the API secret. To confirm the
 * secret, load a release build and watch Realtime in Google Analytics.
 */
'use strict';

const { createAnalytics, EVENT_SCHEMA } = require('../analytics.js');
const { version } = require('../manifest.json');

// One realistic sample per event in EVENT_SCHEMA.
const SAMPLES = {
  extension_installed: {},
  extension_updated: { previous_version: '3.5.0' },
  scan_completed: {
    trigger: 'open',
    result: 'found',
    framework: 'react',
    framework_count: 1,
    var_count: 9,
    secret_count: 2,
    scripts_scanned: 4,
    duration_ms: 812,
  },
  tab_switched: { tab: 'search' },
  filter_applied: { filter: 'secrets' },
  search_used: { surface: 'variables' },
  copy_value: {},
  copy_all: { var_count: 9 },
  export_file: { format: 'env', var_count: 9 },
  theme_changed: { theme: 'dark' },
  outbound_click: { target: 'feedback' },
  review_prompt: { action: 'shown', ask_number: 1 },
};

function memoryArea() {
  const data = {};
  return {
    get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (items) => void Object.assign(data, items),
    remove: async (keys) => [].concat(keys).forEach((k) => delete data[k]),
  };
}

async function main() {
  const measurementId = (process.env.GA_MEASUREMENT_ID || '').trim();
  const apiSecret = (process.env.GA_API_SECRET || '').trim();
  if (!measurementId || !apiSecret) {
    console.error('Set GA_MEASUREMENT_ID and GA_API_SECRET.');
    process.exitCode = 1;
    return;
  }

  const missing = Object.keys(EVENT_SCHEMA).filter((name) => !(name in SAMPLES));
  if (missing.length > 0) {
    console.error(`No sample for: ${missing.join(', ')}. Add them to SAMPLES.`);
    process.exitCode = 1;
    return;
  }

  let lastResult = null;
  const analytics = createAnalytics({
    config: { measurementId, apiSecret, debug: true },
    storage: { local: memoryArea(), session: memoryArea() },
    fetch: async (url, options) => {
      const response = await fetch(url, options);
      lastResult = { status: response.status, body: await response.clone().json().catch(() => null) };
      return response;
    },
    extensionVersion: version,
    randomInt: () => crypto.getRandomValues(new Uint32Array(1))[0],
    logger: { info() {}, warn: console.warn },
  });

  if (!analytics.isConfigured()) {
    console.error(`"${measurementId}" is not a GA4 measurement ID (G-XXXXXXXXXX).`);
    process.exitCode = 1;
    return;
  }

  let failures = 0;
  for (const [name, params] of Object.entries(SAMPLES)) {
    lastResult = null;
    const sent = await analytics.track(name, params);
    const messages = (lastResult && lastResult.body && lastResult.body.validationMessages) || null;
    if (!sent || !lastResult || lastResult.status !== 200 || !messages) {
      failures++;
      console.log(`✗ ${name}: no validation response (HTTP ${lastResult ? lastResult.status : 'none'})`);
    } else if (messages.length > 0) {
      failures++;
      console.log(`✗ ${name}:`);
      messages.forEach((m) => console.log(`    ${m.validationCode} ${m.fieldPath}: ${m.description}`));
    } else {
      console.log(`✓ ${name}`);
    }
  }

  console.log(failures === 0 ? '\nAll events are valid.' : `\n${failures} event(s) failed validation.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
