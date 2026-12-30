// @ts-check
/**
 * Shared setup for end-to-end tests of the packaged extension (not a spec).
 *
 * Builds the release zip with test GA credentials, serves the repo locally,
 * loads the extension in Chromium, and captures every request to Google
 * Analytics (nothing reaches Google). Popups opened with openPopup() scan
 * test-page.html as their "active tab". Needs no demo apps.
 */
const { chromium } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '../..');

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

async function launchPackagedExtension() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'envvars-e2e-'));
  execFileSync(process.execPath, [path.join(REPO, 'scripts/package.js'), '--out', work], {
    env: { PATH: process.env.PATH, GA_MEASUREMENT_ID: 'G-E2ETEST1', GA_API_SECRET: 'e2e-secret' },
  });
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.json'), 'utf8')).version;
  const extDir = path.join(work, `envvars-${version}`);

  /** @type {http.Server} */
  const server = await serve(REPO);
  const port = /** @type {import('net').AddressInfo} */ (server.address()).port;
  const context = await chromium.launchPersistentContext(path.join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });

  async function close() {
    await context.close();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }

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

    /** Opens the popup as a tab whose "active tab" is the test page. */
    async function openPopup() {
      const popup = await context.newPage();
      await popup.addInitScript((tabId) => {
        const original = chrome.tabs.query.bind(chrome.tabs);
        // @ts-ignore
        chrome.tabs.query = (q) => (q && q.active ? Promise.resolve([{ id: tabId }]) : original(q));
      }, siteTab.id);
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      return popup;
    }

    return { context, worker, extensionId, version, port, captured, openPopup, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { launchPackagedExtension };
