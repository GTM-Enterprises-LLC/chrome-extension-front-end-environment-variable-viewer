// @ts-check
/**
 * End-to-end check of the feedback link and the review request in the
 * packaged extension. Store and GitHub pages are stubbed; nothing leaves the
 * machine. See support/packaged-extension.js.
 *
 *   npm run test:e2e:analytics
 */
const { test, expect } = require('@playwright/test');
const { launchPackagedExtension } = require('./support/packaged-extension');

const REPO_URL = 'https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer';

test('the review request shows when due, links to the store reviews, and stops after an answer or a second ask', async () => {
  test.setTimeout(120000);
  const ext = await launchPackagedExtension();
  const { context, worker, extensionId, version, captured } = ext;

  /** Stores a review state relative to the browser's clock. */
  const seed = (state) =>
    worker.evaluate((s) => {
      const DAY = 24 * 60 * 60 * 1000;
      const now = Date.now();
      return chrome.storage.local.set({
        reviewPrompt: {
          firstSeen: now - s.daysSinceFirstRun * DAY,
          scans: s.scans,
          days: s.days,
          lastDay: Math.floor(now / DAY) - 1,
          asks: s.asks,
          nextAskAt: now - 1,
          answered: false,
        },
      });
    }, state);
  const stored = () => worker.evaluate(() => chrome.storage.local.get('reviewPrompt').then((r) => r.reviewPrompt));
  /** Clicks a link that opens a new tab and returns that tab's URL. */
  const openedBy = async (page, selector) => {
    const [tab] = await Promise.all([context.waitForEvent('page'), page.click(selector)]);
    const url = tab.url();
    await tab.close();
    return url;
  };

  try {
    await context.route('https://github.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' })
    );

    // One successful scan short of the first ask.
    await seed({ daysSinceFirstRun: 8, scans: 4, days: 2, asks: 0 });
    const popup = await ext.openPopup();
    await expect(popup.locator('#content')).toBeVisible({ timeout: 20000 });
    await expect(popup.locator('#reviewBanner')).toBeVisible();
    // On screen without scrolling: an ask nobody sees would still use up one of the two.
    await popup.setViewportSize({ width: 500, height: 600 });
    await expect(popup.locator('#reviewBanner')).toBeInViewport({ ratio: 1 });
    await expect(popup.locator('#reviewProblemLink')).toHaveAttribute(
      'href',
      `${REPO_URL}/issues/new?template=bug_report.yml&version=${version}`
    );

    // Playwright's Chromium closes the whole browser on any chromewebstore.google.com navigation,
    // even a stubbed one, so check the link, then click it with the navigation cancelled.
    await expect(popup.locator('#reviewLink')).toHaveAttribute(
      'href',
      `https://chromewebstore.google.com/detail/${extensionId}/reviews`
    );
    await popup.evaluate(() => {
      const link = /** @type {HTMLElement} */ (document.getElementById('reviewLink'));
      link.addEventListener('click', (e) => e.preventDefault());
    });
    await popup.click('#reviewLink');
    await expect(popup.locator('#reviewBanner')).toBeHidden();
    await expect.poll(stored).toMatchObject({ scans: 5, days: 3, asks: 1, answered: true });

    // After an answer, later popups do not ask.
    await popup.reload();
    await expect(popup.locator('#content')).toBeVisible({ timeout: 20000 });
    await expect.poll(stored).toMatchObject({ scans: 6, asks: 1 });
    await expect(popup.locator('#reviewBanner')).toBeHidden();

    // The footer link opens GitHub's issue chooser with the version.
    expect(await openedBy(popup, '#feedbackLink')).toBe(`${REPO_URL}/issues/new/choose?version=${version}`);

    // A second ask after an unanswered first one; dismissing it ends the asks.
    await seed({ daysSinceFirstRun: 100, scans: 9, days: 6, asks: 1 });
    await popup.reload();
    await expect(popup.locator('#reviewBanner')).toBeVisible({ timeout: 20000 });
    await popup.click('#reviewDismiss');
    await expect(popup.locator('#reviewBanner')).toBeHidden();
    await popup.reload();
    await expect(popup.locator('#content')).toBeVisible({ timeout: 20000 });
    await expect.poll(stored).toMatchObject({ scans: 11, asks: 2, answered: false });
    await expect(popup.locator('#reviewBanner')).toBeHidden();

    const feedbackEvents = () =>
      captured
        .map((c) => JSON.parse(c.body).events[0])
        .filter((e) => e.name === 'review_prompt' || e.name === 'outbound_click')
        .map((e) => ({ name: e.name, action: e.params.action, ask: e.params.ask_number, target: e.params.target }));
    await expect.poll(feedbackEvents).toEqual([
      { name: 'review_prompt', action: 'shown', ask: 1, target: undefined },
      { name: 'review_prompt', action: 'review', ask: 1, target: undefined },
      { name: 'outbound_click', action: undefined, ask: undefined, target: 'feedback' },
      { name: 'review_prompt', action: 'shown', ask: 2, target: undefined },
      { name: 'review_prompt', action: 'dismiss', ask: 2, target: undefined },
    ]);
  } finally {
    await ext.close();
  }
});
