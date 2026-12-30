/*
 * EnvVars feedback links and the Chrome Web Store review prompt.
 *
 * The review prompt asks at most twice per install, and only after the
 * extension has worked for someone on several days:
 *   - at least 7 days after it first ran,
 *   - at least 5 scans that found variables, on at least 3 different days,
 *   - right after a scan that found variables (never after a failure).
 * Showing the banner counts as an ask, whether or not it is answered, and the
 * next ask waits 90 days. Choosing "Leave a review" or "Report a problem" ends
 * the asks for good.
 *
 * Everything it counts stays in chrome.storage.local; nothing here is sent
 * anywhere. The popup reports what people click through analytics.js.
 *
 * Loaded by popup.html and background.js, and by Node for tests.
 */
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const STORAGE_KEY = 'reviewPrompt';
  const REPO_URL = 'https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer';

  // Survey opened after someone uninstalls. Empty means off. "{version}" is
  // replaced with the extension version, for example
  // 'https://docs.google.com/forms/d/e/FORM_ID/viewform?usp=pp_url&entry.123={version}'.
  // Before turning it on, add the uninstall survey to PRIVACY_POLICY.md (see ANALYTICS.md).
  const UNINSTALL_SURVEY_URL = '';
  const MAX_UNINSTALL_URL_LENGTH = 1023; // chrome.runtime.setUninstallURL limit

  const RULES = Object.freeze({
    minDaysSinceFirstRun: 7,
    minSuccessfulScans: 5,
    minActiveDays: 3,
    daysBetweenAsks: 90,
    maxAsks: 2,
  });

  function reviewUrl(extensionId) {
    return `https://chromewebstore.google.com/detail/${encodeURIComponent(extensionId)}/reviews`;
  }

  /** The bug report form, with the version field filled in. */
  function bugReportUrl(version) {
    return `${REPO_URL}/issues/new?template=bug_report.yml&version=${encodeURIComponent(version)}`;
  }

  /** GitHub's template chooser; it passes the version on to whichever form is picked. */
  function feedbackUrl(version) {
    return `${REPO_URL}/issues/new/choose?version=${encodeURIComponent(version)}`;
  }

  /** The uninstall survey URL for this version, or '' (which tells Chrome to open nothing). */
  function uninstallUrl(template, version) {
    if (typeof template !== 'string' || template === '') return '';
    const url = template.split('{version}').join(encodeURIComponent(version));
    return /^https?:\/\//.test(url) && url.length <= MAX_UNINSTALL_URL_LENGTH ? url : '';
  }

  const dayOf = (time) => Math.floor(time / DAY_MS);

  /** Reads a stored state, replacing anything missing or malformed with a fresh start at `time`. */
  function normalize(raw, time) {
    const stored = raw && typeof raw === 'object' ? raw : {};
    const count = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);
    return {
      firstSeen: count(stored.firstSeen, time),
      scans: count(stored.scans, 0),
      days: count(stored.days, 0),
      lastDay: Number.isFinite(stored.lastDay) ? stored.lastDay : null,
      asks: count(stored.asks, 0),
      nextAskAt: count(stored.nextAskAt, 0),
      answered: stored.answered === true,
    };
  }

  /** Counts a scan that found variables, and the day it happened on. */
  function recordSuccess(state, time) {
    const day = dayOf(time);
    return {
      ...state,
      scans: state.scans + 1,
      days: day === state.lastDay ? state.days : state.days + 1,
      lastDay: day,
    };
  }

  function isDue(state, time) {
    return (
      !state.answered &&
      state.asks < RULES.maxAsks &&
      time >= state.nextAskAt &&
      time - state.firstSeen >= RULES.minDaysSinceFirstRun * DAY_MS &&
      state.scans >= RULES.minSuccessfulScans &&
      state.days >= RULES.minActiveDays
    );
  }

  function recordAsk(state, time) {
    return { ...state, asks: state.asks + 1, nextAskAt: time + RULES.daysBetweenAsks * DAY_MS };
  }

  /**
   * deps:
   *   storage  a chrome.storage area (promise-based get/set)
   *   now      () => epoch ms
   */
  function createReviewPrompt({ storage, now = () => Date.now() }) {
    let current = null;
    let chain = Promise.resolve();

    async function scan(found) {
      const time = now();
      let state = normalize((await storage.get(STORAGE_KEY))[STORAGE_KEY], time);
      let ask = 0;
      if (found) {
        state = recordSuccess(state, time);
        if (isDue(state, time)) {
          state = recordAsk(state, time);
          ask = state.asks;
        }
      }
      await storage.set({ [STORAGE_KEY]: state });
      current = state;
      return ask;
    }

    /**
     * Records a finished scan (found: it found at least one variable).
     * Resolves the ask number (1 or 2) when the banner should show now, else 0.
     * Never throws; if storage fails it resolves 0, so a broken store cannot cause repeated asks.
     */
    function onScan(found) {
      const result = chain.then(() => scan(found === true)).catch(() => 0);
      chain = result;
      return result;
    }

    /**
     * Ends the asks for good. Writes synchronously, so the write is on its way
     * even if opening a link closes the popup straight after.
     */
    function answer() {
      if (!current) return;
      current = { ...current, answered: true };
      try {
        Promise.resolve(storage.set({ [STORAGE_KEY]: current })).catch(() => {});
      } catch (_) {
        /* best effort */
      }
    }

    return { onScan, answer };
  }

  const api = {
    createReviewPrompt,
    reviewUrl,
    bugReportUrl,
    feedbackUrl,
    uninstallUrl,
    RULES,
    STORAGE_KEY,
    DAY_MS,
    UNINSTALL_SURVEY_URL,
  };

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    root.EnvVarsFeedback = Object.assign({}, api, {
      reviewPrompt: createReviewPrompt({ storage: chrome.storage.local }),
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
