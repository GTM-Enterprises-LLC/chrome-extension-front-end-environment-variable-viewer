'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const SCRIPT = path.join(REPO, 'scripts/package.js');
const PROJECT_FILES = [
  'manifest.json',
  'background.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'analytics.js',
  'analytics-config.js',
  'feedback.js',
  'icon16.png',
  'icon48.png',
  'icon128.png',
  'package.json',
  'CHANGELOG.md',
];
const CREDENTIALS = { GA_MEASUREMENT_ID: 'G-TEST1234', GA_API_SECRET: 'secret_abc-123' };

// A temp copy of the project pinned to version 9.9.9.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envvars-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of PROJECT_FILES) fs.copyFileSync(path.join(REPO, file), path.join(root, file));
  for (const file of ['manifest.json', 'package.json']) {
    const json = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    json.version = '9.9.9';
    fs.writeFileSync(path.join(root, file), JSON.stringify(json, null, 2));
  }
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '# Changelog\n\n## [9.9.9] - 2030-01-01\n\n- Test release\n');
  return root;
}

// Runs the script with only PATH from the real environment, so local GA_* variables cannot leak in.
function run(root, { env = {}, args = [] } = {}) {
  return spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
}

const zipPath = (root) => path.join(root, 'dist', 'envvars-9.9.9.zip');
const zipList = (zip) => execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n').sort();
const zipRead = (zip, file) => execFileSync('unzip', ['-p', zip, file], { encoding: 'utf8' });

function loadConfig(source) {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  return { ...sandbox.ENVVARS_ANALYTICS_CONFIG };
}

test('builds a zip of only the runtime files, with the credentials injected', (t) => {
  const root = fixture(t);
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 0, result.stderr);

  assert.deepEqual(zipList(zipPath(root)), [
    'analytics-config.js',
    'analytics.js',
    'background.js',
    'feedback.js',
    'icon128.png',
    'icon16.png',
    'icon48.png',
    'manifest.json',
    'popup.css',
    'popup.html',
    'popup.js',
  ]);
  assert.deepEqual(loadConfig(zipRead(zipPath(root), 'analytics-config.js')), {
    measurementId: 'G-TEST1234',
    apiSecret: 'secret_abc-123',
    debug: false,
  });
  assert.equal(JSON.parse(zipRead(zipPath(root), 'manifest.json')).version, '9.9.9');
  // The committed config stays empty.
  assert.deepEqual(loadConfig(fs.readFileSync(path.join(root, 'analytics-config.js'), 'utf8')), {
    measurementId: '',
    apiSecret: '',
    debug: false,
  });
  assert.ok(!result.stdout.includes('secret_abc-123'), 'stdout prints the full API secret');
});

test('a rebuild does not carry over stray files from an earlier build', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'dist', 'envvars-9.9.9'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'envvars-9.9.9', 'stray.txt'), 'old');
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!zipList(zipPath(root)).includes('stray.txt'));
});

test('refuses to build without GA credentials', (t) => {
  const root = fixture(t);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GA_MEASUREMENT_ID and GA_API_SECRET/);
  assert.equal(fs.existsSync(zipPath(root)), false);
});

test('--no-analytics builds with empty credentials', (t) => {
  const root = fixture(t);
  const result = run(root, { args: ['--no-analytics'] });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(loadConfig(zipRead(zipPath(root), 'analytics-config.js')), {
    measurementId: '',
    apiSecret: '',
    debug: false,
  });
});

test('rejects a measurement ID that is not GA4', (t) => {
  const root = fixture(t);
  const result = run(root, { env: { ...CREDENTIALS, GA_MEASUREMENT_ID: 'UA-12345-1' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /"UA-12345-1" is not a GA4 measurement ID/);
  assert.equal(fs.existsSync(zipPath(root)), false);
});

test('refuses when manifest.json and package.json versions differ', (t) => {
  const root = fixture(t);
  const pkgFile = path.join(root, 'package.json');
  fs.writeFileSync(pkgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(pkgFile, 'utf8')), version: '9.9.8' }));
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /manifest\.json version 9\.9\.9 does not match package\.json version 9\.9\.8/);
});

test('refuses when CHANGELOG.md has no entry for the version', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '# Changelog\n\n## [9.9.8] - 2029-01-01\n');
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CHANGELOG\.md has no "## \[9\.9\.9\]" entry/);
});

test('refuses when popup.html loads a file that is not packaged', (t) => {
  const root = fixture(t);
  const popup = path.join(root, 'popup.html');
  fs.writeFileSync(popup, fs.readFileSync(popup, 'utf8').replace('</body>', '<script src="extra.js"></script>\n</body>'));
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /popup\.html references extra\.js/);
});

test('refuses when the service worker imports a file that is not packaged', (t) => {
  const root = fixture(t);
  const worker = path.join(root, 'background.js');
  const source = fs.readFileSync(worker, 'utf8');
  assert.ok(source.includes('importScripts('), 'fixture: background.js no longer calls importScripts');
  fs.writeFileSync(worker, source.replace('importScripts(', "importScripts('missing.js', "));
  const result = run(root, { env: CREDENTIALS });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /background\.js references missing\.js/);
});
