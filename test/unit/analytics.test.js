'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createAnalytics,
  sanitizeEvent,
  classifyScanError,
  detectFramework,
} = require('../../analytics.js');

const CONFIG = { measurementId: 'G-TEST1234', apiSecret: 'secret-abc' };
const COLLECT_URL = 'https://www.google-analytics.com/mp/collect?measurement_id=G-TEST1234&api_secret=secret-abc';
const T0 = 1767000000000;
const MINUTE = 60 * 1000;

function memoryArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (items) => void Object.assign(data, items),
    remove: async (keys) => [].concat(keys).forEach((k) => delete data[k]),
  };
}

// Builds an analytics instance around fakes and records every fetch call.
function setup({ config = CONFIG, local = memoryArea(), session = memoryArea(), randoms = [111111111, 222222222] } = {}) {
  const calls = [];
  const clock = { now: T0 };
  const ids = [...randoms];
  const analytics = createAnalytics({
    config,
    storage: { local, session },
    fetch: (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return Promise.resolve({ status: 204 });
    },
    extensionVersion: '3.6.0',
    randomInt: () => ids.shift(),
    now: () => clock.now,
    logger: { info() {}, warn() {} },
  });
  return { analytics, calls, clock, local, session };
}

test('sends nothing and stores nothing when credentials are not configured', async () => {
  const { analytics, calls, local } = setup({ config: { measurementId: '', apiSecret: '' } });
  assert.equal(await analytics.track('copy_value'), false);
  await analytics.init();
  assert.equal(calls.length, 0);
  assert.deepEqual(local.data, {});
});

test('is enabled by default and posts the documented Measurement Protocol payload', async () => {
  const { analytics, calls, local } = setup();
  assert.equal(await analytics.track('export_file', { format: 'env', var_count: 7 }), true);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, COLLECT_URL);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.keepalive, true);
  assert.deepEqual(calls[0].body, {
    client_id: '111111111.1767000000',
    consent: { ad_user_data: 'DENIED', ad_personalization: 'DENIED' },
    user_properties: { extension_version: { value: '3.6.0' } },
    events: [
      {
        name: 'export_file',
        params: {
          format: 'env',
          var_count: 7,
          session_id: String(T0),
          engagement_time_msec: 100,
          extension_version: '3.6.0',
        },
      },
    ],
  });
  assert.equal(local.data.analyticsClientId, '111111111.1767000000');
});

test('drops every parameter that is not in the schema, so page data cannot be sent', async () => {
  const { analytics, calls } = setup();
  await analytics.track('scan_completed', {
    var_count: 3,
    url: 'https://internal.example.com/admin',
    hostname: 'internal.example.com',
    var_name: 'REACT_APP_STRIPE_SECRET',
    framework: 'https://internal.example.com',
    result: 'sk_live_123',
    secret_count: -1,
    duration_ms: 12.5,
  });
  assert.deepEqual(calls[0].body.events[0].params, {
    var_count: 3,
    session_id: String(T0),
    engagement_time_msec: 100,
    extension_version: '3.6.0',
  });
  const raw = calls[0].options.body;
  for (const leaked of ['internal.example.com', 'REACT_APP_STRIPE_SECRET', 'sk_live_123']) {
    assert.ok(!raw.includes(leaked), `request body contains ${leaked}`);
  }
});

test('sanitizeEvent rejects unknown events, including Object prototype names', () => {
  assert.equal(sanitizeEvent('page_url_visited', { url: 'x' }), null);
  assert.equal(sanitizeEvent('constructor', {}), null);
  assert.equal(sanitizeEvent('toString', {}), null);
  assert.deepEqual(sanitizeEvent('extension_updated', { previous_version: '3.5.0' }), {
    name: 'extension_updated',
    params: { previous_version: '3.5.0' },
  });
  assert.deepEqual(sanitizeEvent('extension_updated', { previous_version: 'https://x.test/3.5.0' }), {
    name: 'extension_updated',
    params: {},
  });
});

test('review prompt and feedback events carry only their enums and the ask number', () => {
  assert.deepEqual(sanitizeEvent('review_prompt', { action: 'review', ask_number: 2, page: 'x' }), {
    name: 'review_prompt',
    params: { action: 'review', ask_number: 2 },
  });
  for (const action of ['shown', 'problem', 'dismiss']) {
    assert.deepEqual(sanitizeEvent('review_prompt', { action }).params, { action });
  }
  assert.deepEqual(sanitizeEvent('review_prompt', { action: 'rated 5 stars', ask_number: -1 }).params, {});
  assert.deepEqual(sanitizeEvent('outbound_click', { target: 'feedback' }).params, { target: 'feedback' });
  assert.deepEqual(sanitizeEvent('outbound_click', { target: 'https://github.com' }).params, {});
});

test('an unknown event is not sent', async () => {
  const { analytics, calls } = setup();
  assert.equal(await analytics.track('page_url_visited', { url: 'https://example.com' }), false);
  assert.equal(calls.length, 0);
});

test('opting out stops sending, deletes the install ID and survives a new popup', async () => {
  const local = memoryArea();
  const session = memoryArea();
  const first = setup({ local, session });
  await first.analytics.track('copy_value');
  assert.equal(first.calls.length, 1);

  await first.analytics.setEnabled(false);
  assert.equal(await first.analytics.track('copy_value'), false);
  assert.equal(first.calls.length, 1);
  assert.deepEqual(local.data, { analyticsEnabled: false });
  assert.deepEqual(session.data, {});

  const reopened = setup({ local, session });
  assert.equal(await reopened.analytics.isEnabled(), false);
  assert.equal(await reopened.analytics.track('copy_value'), false);
  assert.equal(reopened.calls.length, 0);
});

test('opting back in starts with a new install ID', async () => {
  const { analytics, calls } = setup();
  await analytics.track('copy_value');
  await analytics.setEnabled(false);
  await analytics.setEnabled(true);
  await analytics.track('copy_value');
  assert.deepEqual(calls.map((c) => c.body.client_id), ['111111111.1767000000', '222222222.1767000000']);
});

test('reuses the stored install ID across popups', async () => {
  const local = memoryArea();
  const first = setup({ local, randoms: [111111111] });
  await first.analytics.track('copy_value');
  const second = setup({ local, randoms: [999999999] });
  await second.analytics.track('copy_value');
  assert.equal(second.calls[0].body.client_id, '111111111.1767000000');
});

test('keeps a session alive through activity and starts a new one after 30 idle minutes', async () => {
  const { analytics, calls, clock } = setup();
  await analytics.track('copy_value');
  clock.now = T0 + 29 * MINUTE;
  await analytics.track('copy_value');
  clock.now = T0 + 58 * MINUTE;
  await analytics.track('copy_value');
  clock.now = T0 + 89 * MINUTE;
  await analytics.track('copy_value');
  assert.deepEqual(
    calls.map((c) => c.body.events[0].params.session_id),
    [String(T0), String(T0), String(T0), String(T0 + 89 * MINUTE)]
  );
});

test('a session started by another page is continued', async () => {
  const session = memoryArea({ analyticsSession: { id: '111', lastActivity: T0 - 5 * MINUTE } });
  const { analytics, calls } = setup({ session });
  await analytics.track('copy_value');
  assert.equal(calls[0].body.events[0].params.session_id, '111');
  assert.deepEqual(session.data.analyticsSession, { id: '111', lastActivity: T0 });
});

test('events tracked before storage loads are sent once it has loaded', async () => {
  const { analytics, calls } = setup();
  const pending = [analytics.track('tab_switched', { tab: 'search' }), analytics.track('copy_value')];
  assert.equal(calls.length, 0);
  assert.deepEqual(await Promise.all(pending), [true, true]);
  assert.deepEqual(calls.map((c) => c.body.events[0].name), ['tab_switched', 'copy_value']);
});

test('after init, track calls fetch synchronously so a closing popup still sends', async () => {
  const { analytics, calls } = setup();
  await analytics.init();
  analytics.track('outbound_click', { target: 'donate' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.events[0].params.target, 'donate');
});

test('debug mode posts to the validation endpoint with strict validation', async () => {
  const { analytics, calls } = setup({ config: { ...CONFIG, debug: true } });
  await analytics.track('copy_value');
  assert.equal(
    calls[0].url,
    'https://www.google-analytics.com/debug/mp/collect?measurement_id=G-TEST1234&api_secret=secret-abc'
  );
  assert.equal(calls[0].body.validation_behavior, 'ENFORCE_RECOMMENDATIONS');
});

test('install IDs use the <number>.<unix seconds> format GA expects', async () => {
  const { analytics, calls } = setup({ randoms: [4294967295] });
  await analytics.track('copy_value');
  assert.equal(calls[0].body.client_id, '4294967295.1767000000');
});

test('fails closed when storage cannot be read', async () => {
  const local = memoryArea();
  local.get = async () => {
    throw new Error('storage unavailable');
  };
  const { analytics, calls } = setup({ local });
  assert.equal(await analytics.track('copy_value'), false);
  assert.equal(calls.length, 0);
});

test('network failures resolve false instead of throwing', async () => {
  const analytics = createAnalytics({
    config: CONFIG,
    storage: { local: memoryArea(), session: memoryArea() },
    fetch: () => Promise.reject(new TypeError('Failed to fetch')),
    extensionVersion: '3.6.0',
    randomInt: () => 111111111,
    logger: { info() {}, warn() {} },
  });
  assert.equal(await analytics.track('copy_value'), false);
});

test('classifyScanError maps Chrome errors to categories, never the message', () => {
  assert.equal(classifyScanError(new Error('Cannot access a chrome:// URL')), 'restricted_page');
  assert.equal(classifyScanError(new Error('The extensions gallery cannot be scripted.')), 'restricted_page');
  assert.equal(
    classifyScanError(new Error('Cannot access contents of url "file:///x.html". Extension manifest must request permission to access this host.')),
    'restricted_page'
  );
  assert.equal(classifyScanError(new Error('Frame with ID 0 is showing error page')), 'restricted_page');
  assert.equal(classifyScanError(new TypeError("Cannot read properties of undefined (reading 'id')")), 'no_tab');
  assert.equal(classifyScanError(new Error('No tab with id: 42.')), 'no_tab');
  assert.equal(classifyScanError(new Error('Unexpected token < in JSON')), 'other');
  assert.equal(classifyScanError(undefined), 'other');
});

test('detectFramework picks the framework with the most variables', () => {
  assert.deepEqual(
    detectFramework({
      NEXT_PUBLIC_API_URL: { source: 'Next.js bundle' },
      NEXT_PUBLIC_KEY: { source: 'Next.js bundle' },
      VITE_MODE: { source: 'Vite bundle' },
      AWS_SECRET_ACCESS_KEY: { source: 'bundled script' },
    }),
    { framework: 'next', framework_count: 2 }
  );
  assert.deepEqual(
    detectFramework({ apiUrl: { source: 'Angular environment' }, production: { source: 'Angular bundle' } }),
    { framework: 'angular', framework_count: 1 }
  );
  assert.deepEqual(detectFramework({ AWS_SECRET_ACCESS_KEY: { source: 'bundled script' } }), {
    framework: 'other',
    framework_count: 0,
  });
  assert.deepEqual(detectFramework({}), { framework: 'none', framework_count: 0 });
});
