// @ts-check
/**
 * End-to-end check of usage analytics in the packaged extension, driven
 * against test-page.html with every Google Analytics request intercepted.
 * See support/packaged-extension.js.
 *
 *   npm run test:e2e:analytics
 */
const { test, expect } = require('@playwright/test');
const { launchPackagedExtension } = require('./support/packaged-extension');

test('the popup sends only schema events, and opting out stops them for good', async () => {
  test.setTimeout(120000);
  const ext = await launchPackagedExtension();
  const { worker, port, captured } = ext;

  try {
    const popup = await ext.openPopup();
    await expect(popup.locator('#content')).toBeVisible({ timeout: 20000 });
    await expect(popup.locator('#analyticsToggleWrap')).toBeVisible();
    await expect(popup.locator('#analyticsToggle')).toBeChecked();

    const varNames = await popup.$$eval('.env-key span', (els) => els.map((e) => (e.textContent || '').trim()));
    const varValues = await popup.$$eval('.value-text', (els) => els.map((e) => (e.textContent || '').trim()));
    expect(varNames.length).toBeGreaterThan(0);

    await popup.click('.filter-btn[data-filter="secrets"]');
    await popup.selectOption('#frameworkSelect', 'react');
    await popup.fill('#searchInput', 'api');
    await popup.fill('#searchInput', 'api_k');
    await popup.click('#themeToggle');
    await popup.click('#exportEnvBtn');
    await popup.click('.tab-btn[data-tab="search"]');
    await popup.fill('#scriptSearchInput', 'env');
    await popup.click('#refreshBtn');
    // The refresh rescans the page, which can take longer than the default 5 s on a busy machine.
    await expect
      .poll(() => captured.filter((c) => c.body.includes('"scan_completed"')).length, { timeout: 20000 })
      .toBe(2);

    const events = captured.map((c) => ({ url: c.url, ...JSON.parse(c.body) }));
    const names = events.map((e) => e.events[0].name);
    expect(names).toContain('extension_installed');
    expect(names.filter((n) => n !== 'extension_installed')).toEqual([
      'scan_completed',
      'filter_applied',
      'filter_applied',
      'search_used',
      'theme_changed',
      'export_file',
      'tab_switched',
      'search_used',
      'scan_completed',
    ]);
    const scans = events.filter((e) => e.events[0].name === 'scan_completed').map((e) => e.events[0].params);
    expect(scans[0]).toMatchObject({ trigger: 'open', result: 'found', var_count: varNames.length });
    expect(scans[1]).toMatchObject({ trigger: 'refresh', result: 'found' });
    expect(events.map((e) => e.events[0].params.filter).filter(Boolean)).toEqual(['secrets', 'react']);
    expect(new Set(events.map((e) => e.client_id)).size).toBe(1);
    expect(events[0].client_id).toMatch(/^\d+\.\d{10}$/);
    expect(new Set(events.map((e) => e.url.split('?')[0]))).toEqual(
      new Set(['https://www.google-analytics.com/mp/collect'])
    );

    // Nothing from the page may appear in any request.
    const sent = captured.map((c) => c.url + c.body).join('\n');
    for (const needle of ['127.0.0.1', `:${port}`, 'test-page', ...varNames, ...varValues.filter((v) => v.length > 3)]) {
      expect(sent, `request contained "${needle}"`).not.toContain(needle);
    }

    // Opt out: no more requests, the install ID is deleted, and the choice survives a new popup.
    const beforeOptOut = captured.length;
    await popup.uncheck('#analyticsToggle');
    await expect.poll(() => worker.evaluate(() => chrome.storage.local.get('analyticsEnabled'))).toEqual({
      analyticsEnabled: false,
    });
    await popup.click('.tab-btn[data-tab="variables"]');
    await popup.click('.filter-btn[data-filter="all"]');
    await popup.click('#themeToggle');
    await popup.click('#refreshBtn');
    await popup.reload();
    await expect(popup.locator('#analyticsToggleWrap')).toBeVisible();
    await expect(popup.locator('#analyticsToggle')).not.toBeChecked();
    await expect(popup.locator('#content')).toBeVisible({ timeout: 20000 });
    await popup.waitForTimeout(1000);
    expect(captured.length).toBe(beforeOptOut);
    const stored = await worker.evaluate(() => chrome.storage.local.get(null));
    expect(Object.keys(stored)).not.toContain('analyticsClientId');
  } finally {
    await ext.close();
  }
});
