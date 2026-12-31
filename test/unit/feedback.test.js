'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  createReviewPrompt,
  reviewUrl,
  bugReportUrl,
  feedbackUrl,
  uninstallUrl,
  UNINSTALL_SURVEY_URL,
} = require('../../feedback.js');

const REPO = path.resolve(__dirname, '../..');
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// Noon UTC on day 20451, so adding hours stays on the same day.
const T0 = 1767009600000;

function memoryArea(initial = {}) {
  const data = { ...initial };
  const area = {
    data,
    sets: 0,
    get: async (key) => (key in data ? { [key]: data[key] } : {}),
    set: (items) => {
      area.sets += 1;
      Object.assign(data, items);
      return Promise.resolve();
    },
  };
  return area;
}

function setup(stored) {
  const storage = memoryArea(stored === undefined ? {} : { reviewPrompt: stored });
  const clock = { now: T0 };
  const prompt = createReviewPrompt({ storage, now: () => clock.now });
  // Runs one successful scan at `at` and returns the ask number.
  const scanAt = (at, found = true) => {
    clock.now = at;
    return prompt.onScan(found);
  };
  return { storage, clock, prompt, scanAt, state: () => storage.data.reviewPrompt };
}

// A stored state that is one successful scan away from the first ask.
const ALMOST_DUE = { firstSeen: T0 - 8 * DAY, scans: 4, days: 2, lastDay: 20450, asks: 0, nextAskAt: 0, answered: false };

test('feedback links point at the store reviews page and the GitHub forms, with the version', () => {
  assert.equal(
    reviewUrl('abcdefghijklmnopabcdefghijklmnop'),
    'https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop/reviews'
  );
  assert.equal(
    bugReportUrl('3.7.0'),
    'https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer/issues/new?template=bug_report.yml&version=3.7.0'
  );
  assert.equal(
    feedbackUrl('3.7.0'),
    'https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer/issues/new/choose?version=3.7.0'
  );
});

test('the issue forms the links rely on exist and both have a "version" field', () => {
  for (const file of ['bug_report.yml', 'feature_request.yml']) {
    const form = fs.readFileSync(path.join(REPO, '.github/ISSUE_TEMPLATE', file), 'utf8');
    assert.match(form, /^ {4}id: version$/m, `${file} has no field with id "version"`);
  }
});

test('uninstall survey: off by default, version filled in, and only valid http(s) URLs', () => {
  assert.equal(UNINSTALL_SURVEY_URL, '');
  assert.equal(uninstallUrl('', '3.7.0'), '');
  assert.equal(
    uninstallUrl('https://docs.google.com/forms/d/e/X/viewform?usp=pp_url&entry.1={version}', '3.7.0'),
    'https://docs.google.com/forms/d/e/X/viewform?usp=pp_url&entry.1=3.7.0'
  );
  assert.equal(uninstallUrl('https://example.com/bye', '3.7.0'), 'https://example.com/bye');
  assert.equal(uninstallUrl('javascript:alert(1)', '3.7.0'), '');
  assert.equal(uninstallUrl('chrome://extensions', '3.7.0'), '');
  const base = 'https://example.com/?q=';
  assert.equal(uninstallUrl(base + 'a'.repeat(1023 - base.length), '3.7.0').length, 1023);
  assert.equal(uninstallUrl(base + 'a'.repeat(1024 - base.length), '3.7.0'), '');
});

test('first ask comes on the scan that meets all three rules, not before', async () => {
  const { scanAt, state } = setup();
  assert.equal(await scanAt(T0), 0); // day 0
  assert.equal(await scanAt(T0 + HOUR), 0); // same day: 2 scans, 1 day
  assert.equal(await scanAt(T0 + DAY), 0); // day 1
  assert.equal(await scanAt(T0 + DAY + HOUR), 0); // 4 scans, 2 days
  assert.equal(await scanAt(T0 + 7 * DAY), 1); // 5 scans, 3 days, 7 days in
  assert.deepEqual(state(), {
    firstSeen: T0,
    scans: 5,
    days: 3,
    lastDay: 20458,
    asks: 1,
    nextAskAt: T0 + 97 * DAY,
    answered: false,
  });
});

test('each rule on its own holds the ask back', async () => {
  const cases = {
    'under 7 days since first run': { ...ALMOST_DUE, firstSeen: T0 - 7 * DAY + 1 },
    'only 4 successful scans': { ...ALMOST_DUE, scans: 3 },
    'only 2 active days': { ...ALMOST_DUE, days: 1 },
  };
  // The scan in each case lands on a new day (20451), so days goes up by one.
  for (const [name, stored] of Object.entries(cases)) {
    const { scanAt } = setup(stored);
    assert.equal(await scanAt(T0), 0, name);
  }
  // And with all three met, the same scan asks.
  const { scanAt } = setup(ALMOST_DUE);
  assert.equal(await scanAt(T0), 1);
});

test('a scan that found nothing or failed never asks, and is not counted', async () => {
  const { scanAt, state } = setup(ALMOST_DUE);
  assert.equal(await scanAt(T0, false), 0);
  assert.equal(state().scans, 4);
  assert.equal(state().days, 2);
  assert.equal(await scanAt(T0 + HOUR, true), 1);
});

test('an unanswered ask waits 90 days, the second ask is the last', async () => {
  const { scanAt, state } = setup(ALMOST_DUE);
  assert.equal(await scanAt(T0), 1);
  assert.equal(await scanAt(T0 + HOUR), 0); // same popup or same day
  assert.equal(await scanAt(T0 + 90 * DAY - 1), 0);
  assert.equal(await scanAt(T0 + 90 * DAY), 2);
  assert.equal(await scanAt(T0 + 181 * DAY), 0);
  assert.equal(await scanAt(T0 + 2000 * DAY), 0);
  assert.equal(state().asks, 2);
});

test('answering ends the asks for good', async () => {
  const { prompt, scanAt, state } = setup(ALMOST_DUE);
  assert.equal(await scanAt(T0), 1);
  prompt.answer();
  assert.equal(state().answered, true);
  assert.equal(await scanAt(T0 + 90 * DAY), 0);
  assert.equal(await scanAt(T0 + 1000 * DAY), 0);
});

test('answer writes to storage synchronously, before a closing popup can stop it', async () => {
  const { prompt, scanAt, storage } = setup(ALMOST_DUE);
  await scanAt(T0);
  const before = storage.sets;
  prompt.answer();
  assert.equal(storage.sets, before + 1);
  assert.equal(storage.data.reviewPrompt.answered, true);
});

test('storage failures never ask and never throw', async () => {
  const failingRead = createReviewPrompt({
    storage: { get: async () => { throw new Error('read'); }, set: async () => {} },
    now: () => T0,
  });
  assert.equal(await failingRead.onScan(true), 0);

  // If the ask cannot be recorded, do not show it: it would come back on every scan.
  const area = memoryArea({ reviewPrompt: ALMOST_DUE });
  area.set = async () => { throw new Error('write'); };
  const failingWrite = createReviewPrompt({ storage: area, now: () => T0 });
  assert.equal(await failingWrite.onScan(true), 0);
});

test('a malformed stored value starts over from this scan', async () => {
  const { scanAt, state } = setup('garbage');
  assert.equal(await scanAt(T0), 0);
  assert.deepEqual(state(), {
    firstSeen: T0,
    scans: 1,
    days: 1,
    lastDay: 20451,
    asks: 0,
    nextAskAt: 0,
    answered: false,
  });
});

test('scans that finish together are all counted', async () => {
  const { prompt, state } = setup();
  await Promise.all([prompt.onScan(true), prompt.onScan(true), prompt.onScan(true)]);
  assert.equal(state().scans, 3);
});
