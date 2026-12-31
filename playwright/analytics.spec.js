// @ts-check
/**
 * End-to-end check of usage analytics in the packaged extension.
 *
 * Builds the release zip with test GA credentials, loads it in Chromium,
 * intercepts every request to Google Analytics (nothing reaches Google), and
 * drives the popup against test-page.html served locally. Needs no demo apps.
 *
 *   npm run test:e2e:analytics
 */
const { test, expect, chromium } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');

function serve(root) {
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent((req.url || '/').split('?')[0]));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'application/javascript' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the popup sends only schema events, and opting out stops them for good', async () => {
  test.setTimeout(120000);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'envvars-e2e-'));
  execFileSync(process.execPath, [path.join(REPO, 'scripts/package.js'), '--out', work], {
    env: { PATH: process.env.PATH, GA_MEASUREMENT_ID: 'G-E2ETEST1', GA_API_SECRET: 'e2e-secret' },
  });
  const version = require('../manifest.json').version;
  const extDir = path.join(work, `envvars-${version}`);

  /** @type {http.Server} */
  const server = await serve(REPO);
  const port = /** @type {import('net').AddressInfo} */ (server.address()).port;
  const context = await chromium.launchPersistentContext(path.join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });

  try {
    /** @type {{url: string, body: string}[]} */
    const captured = [];
    await context.route('https://www.google-analytics.com/**', async (route) => {
      captured.push({ url: route.request().url(), body: route.request().postData() || '' });
      await route.fulfill({ status: 204, body: '' });
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;

    const site = await context.newPage();
    await site.goto(`http://127.0.0.1:${port}/test-page.html`);
    const [siteTab] = await worker.evaluate((p) => chrome.tabs.query({ url: `http://127.0.0.1:${p}/*` }), port);

    const popup = await context.newPage();
    // The popup scans "the active tab"; point that at the test page.
    await popup.addInitScript((tabId) => {
      const original = chrome.tabs.query.bind(chrome.tabs);
      // @ts-ignore
      chrome.tabs.query = (q) => (q && q.active ? Promise.resolve([{ id: tabId }]) : original(q));
    }, siteTab.id);
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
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
    await context.close();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
