// Service worker: reports installs and version updates to usage analytics.
// It sends nothing else. See ANALYTICS.md.
importScripts('analytics-config.js', 'analytics.js');

chrome.runtime.onInstalled.addListener((details) => {
  const analytics = globalThis.EnvVarsAnalytics;
  if (!analytics) return;
  if (details.reason === 'install') {
    analytics.track('extension_installed');
  } else if (details.reason === 'update' && details.previousVersion !== chrome.runtime.getManifest().version) {
    analytics.track('extension_updated', { previous_version: details.previousVersion });
  }
});
