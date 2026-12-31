# Privacy Policy for EnvVars Chrome Extension

**Last Updated: December 30, 2026**
**Version: 3.7.0**

## Overview

EnvVars ("the Extension") is a browser extension developed by GTM Enterprises LLC that helps developers detect environment variables and hardcoded secrets exposed in frontend JavaScript. This privacy policy explains what the Extension reads, what it stores on your device, and what it sends.

## Page Data the Extension Reads

When you click the extension icon, the Extension reads the following from the active tab:

- **JavaScript environment variables** exposed by frontend frameworks (React, Vite, Next.js, Vue, Nuxt, Gatsby, Angular, Svelte, etc.)
- **Script content** loaded by the page, to detect bundled environment variables and hardcoded secrets
- **Framework configuration objects** (e.g., `window.__NEXT_DATA__`, `window.__NUXT__`)

This page data is processed locally in your browser, shown only in the extension popup, and discarded when the popup closes. **It is never stored and never sent anywhere**, including to us and to Google Analytics.

## Usage Analytics

The Extension sends anonymous usage statistics to Google Analytics so we can see which features are used and where the Extension fails. This is **on by default**, and you can turn it off at any time (see [Turning Analytics Off](#turning-analytics-off)).

### What Is Sent

- **Scan results, as numbers and categories:** how many variables and suspected secrets were found, how many scripts were scanned, how long the scan took, which framework the detected variables suggest (for example "react"), and, if the scan failed, a category such as "restricted page".
- **Feature use:** which tab, filter, search box, copy or export button, theme, donate link, website link or feedback link you used. Searches are counted; the search text is not sent.
- **Review requests:** if the Extension asks you for a Chrome Web Store review, that it asked, whether it was the first or second time, and whether you chose to leave a review, report a problem or close the request. Reviews and GitHub issues are written on those sites, under their own privacy policies; the Extension does not see or send what you write there.
- **Install and update events**, with the previous version number on update.
- **With every event:** the extension version, a random install ID, and a session ID based on the time.

### What Is Never Sent

- ❌ Page URLs, hostnames, titles or content
- ❌ Environment variable names or values, or detected secrets
- ❌ Search terms or script contents
- ❌ Your name, email address or any account information

Every event and parameter the Extension can send is listed in [`analytics.js`](https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer/blob/main/analytics.js). Anything not on that list is dropped before sending.

### Identifiers

The install ID is a random value created the first time analytics runs. It is not linked to your Google account or any other account. Turning analytics off deletes it, and turning analytics back on creates a new one.

### Google Analytics

Events are sent to Google Analytics 4 with Google's Measurement Protocol. Like any web request, they reach Google from your IP address; the Extension does not put location or IP data in the events. Every event marks ad personalization and ad user data as denied (`ad_personalization` and `ad_user_data` set to `DENIED`). Google processes this data under the [Google Privacy Policy](https://policies.google.com/privacy). Google Analytics keeps event-level data for at most 14 months; aggregated reports, such as daily totals, may be kept longer.

### Turning Analytics Off

Uncheck **Anonymous usage stats** at the bottom of the extension popup. The Extension stops sending events immediately, deletes the install ID, and remembers your choice. Events sent before you turned it off stay in Google Analytics until they expire. Builds without analytics credentials, such as one you build yourself from the source code, never send events.

## Data Stored on Your Device

The Extension keeps these values in Chrome's extension storage on your device:

- Your light/dark theme choice
- Your analytics choice
- The random analytics install ID (only while analytics is on) and the current analytics session
- Counts that decide when to ask for a review: when the Extension first ran, how many scans found variables and on how many days, how many times it has asked, and whether you answered. These never leave your device.

## Other Network Requests

- **The page's scripts:** to scan bundled code, the Extension downloads the JavaScript files the active page loads (and, for Next.js sites, their source maps) from the same servers the page loaded them from.
- **Popup fonts and logo:** the popup loads its fonts from Google Fonts and the GTM Enterprises logo from gtmenterprisesllc.com. These requests contain no page data.

## Data Sharing

We do not sell, trade, or transfer user data. The only data that leaves your browser for a service we use is the anonymous usage statistics described above, which Google Analytics processes on our behalf. The use of information received from the Extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## Permissions Explained

| Permission | Why It's Needed |
|------------|-----------------|
| `activeTab` | To access the current page when you click the extension icon |
| `scripting` | To inject a script that reads environment variables from the page |
| `storage` | To remember your theme and analytics choices, the analytics install ID, and when to ask for a review |
| `<all_urls>` | To work on any website and download the page's JavaScript files for scanning |

## Development and Testing

The Extension includes automated testing infrastructure (Playwright, Cypress) for quality assurance. **These testing tools are development-only dependencies** and are:
- NOT included in the distributed extension
- NOT executed when you use the extension
- NOT able to access your data
- Used only by developers to ensure extension quality

## Open Source

This extension is open source. You can review the complete source code at:
https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer

## Changes to This Policy

We may update this privacy policy from time to time. Changes will be posted to this page with an updated revision date.

## Contact

If you have questions about this privacy policy or the Extension's data practices, please:

- **Open an issue** on our GitHub repository: https://github.com/GTM-Enterprises-LLC/chrome-extension-front-end-environment-variable-viewer/issues
- **Email**: support@gtmenterprisesllc.com

## Consent

By using the EnvVars Chrome Extension, you consent to this privacy policy.

---

*GTM Enterprises LLC*
