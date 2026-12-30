// Service worker: reports installs and version updates to usage analytics, and
// sets the optional uninstall survey. It sends nothing else. See ANALYTICS.md.
importScripts('analytics-config.js', 'analytics.js', 'feedback.js');

chrome.runtime.onInstalled.addListener((details) => {
  const version = chrome.runtime.getManifest().version;

  const analytics = globalThis.EnvVarsAnalytics;
  if (analytics) {
    if (details.reason === 'install') {
      analytics.track('extension_installed');
    } else if (details.reason === 'update' && details.previousVersion !== version) {
      analytics.track('extension_updated', { previous_version: details.previousVersion });
    }
  }

  // An empty URL tells Chrome to open nothing, which also clears a survey set by an earlier version.
  const feedback = globalThis.EnvVarsFeedback;
  if (feedback) {
    chrome.runtime.setUninstallURL(feedback.uninstallUrl(feedback.UNINSTALL_SURVEY_URL, version)).catch(() => {});
  }
});
