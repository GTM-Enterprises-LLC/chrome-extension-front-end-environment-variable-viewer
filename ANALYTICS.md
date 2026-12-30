# Usage Analytics

EnvVars sends anonymous usage events to Google Analytics 4 so we can see which features are used, which frameworks people scan, and where scans fail. This page is for maintainers: what is sent, how to set up Google Analytics, and how to add an event.

## How It Works

- Manifest V3 extensions cannot load `gtag.js`, so [`analytics.js`](analytics.js) POSTs events to the GA4 [Measurement Protocol](https://developers.google.com/analytics/devguides/collection/protocol/ga4).
- The popup ([`popup.js`](popup.js)) sends feature events. The service worker ([`background.js`](background.js)) sends install and update events.
- **Opt-out:** analytics is on by default. The **Anonymous usage stats** checkbox in the popup footer turns it off, which deletes the random install ID and stops all sending.
- **Off in development:** the committed [`analytics-config.js`](analytics-config.js) has empty credentials, so an unpacked build from the repository sends nothing. `npm run package` writes the real credentials into the release zip only.

## Privacy Guarantees

Only the events and parameters declared in `EVENT_SCHEMA` in `analytics.js` can be sent. Every parameter is an enum value, a non-negative integer or a version string. There is no free-text parameter, so page URLs, hostnames, variable names, values, search terms and script contents cannot be sent, even by a mistaken call. Unknown events and parameters are dropped. The unit tests in [`test/unit/analytics.test.js`](test/unit/analytics.test.js) check this.

Every request also sets `consent.ad_user_data` and `consent.ad_personalization` to `DENIED`.

If you change what is collected, update the privacy policy in all three places: [`PRIVACY_POLICY.md`](PRIVACY_POLICY.md), [`docs/privacy.html`](docs/privacy.html) and `PRIVACY_POLICY_WEB.html`, plus the copy hosted at gtmenterprisesllc.com.

## Events

| Event | When | Parameters |
|-------|------|------------|
| `extension_installed` | First install | none |
| `extension_updated` | Version update | `previous_version` |
| `scan_completed` | Popup opens or Refresh is clicked | `trigger` (open, refresh), `result` (found, none, error), `error_type` (restricted_page, no_tab, other), `framework` (react, vite, next, vue, nuxt, gatsby, angular, other, none), `framework_count`, `var_count`, `secret_count`, `scripts_scanned`, `duration_ms` |
| `tab_switched` | Variables / Script Search tab clicked | `tab` (variables, search) |
| `filter_applied` | Filter button or framework dropdown | `filter` (all, node, secrets, react, vite, next, vue, nuxt, gatsby) |
| `search_used` | First search per popup, per search box | `surface` (variables, scripts) |
| `copy_value` | A single value is copied | none |
| `copy_all` | Copy All | `var_count` |
| `export_file` | Export JSON / Export .env | `format` (json, env), `var_count` |
| `theme_changed` | Theme toggle | `theme` (light, dark) |
| `outbound_click` | Donate button or GTM Enterprises link | `target` (donate, website) |

Every event also carries `extension_version`, `session_id` (30-minute inactivity timeout) and `engagement_time_msec`. Requests also set the user property `extension_version`.

`framework` is the framework with the most detected variables, judged from variable prefixes (`REACT_APP_`, `VITE_`, `NEXT_PUBLIC_`…) and detection sources (Angular). Vue 3 and SvelteKit apps use `VITE_` variables, so they count as `vite`.

## Google Analytics Setup (one time)

1. **Create a GA4 property** for the extension: Admin → Create → Property. Keep it separate from any website property so the data stays clean.
2. **Add a Web data stream.** Measurement Protocol ignores the stream URL, so any URL you own is fine. Copy the **Measurement ID** (`G-XXXXXXXXXX`).
3. **Create an API secret:** Admin → Data collection and modification → Data streams → your stream → **Measurement Protocol API secrets** → Create.
4. **Set data retention** to 14 months or less (Admin → Data collection and modification → Data retention). The privacy policy promises at most 14 months.
5. **Register custom definitions** (Admin → Data display → Custom definitions) before the first release, because reports only include data received after a definition exists:
   - **Event-scoped dimensions:** `trigger`, `result`, `error_type`, `framework`, `tab`, `filter`, `surface`, `format`, `theme`, `target`, `previous_version`, `extension_version`
   - **User-scoped dimension:** `extension_version`, named something like "Extension version (user)" so it doesn't clash with the event-scoped one
   - **Custom metrics** (event-scoped): `var_count`, `secret_count`, `scripts_scanned`, `framework_count` (unit: Standard), and `duration_ms` (unit: Milliseconds)
6. **Store the credentials** as the GitHub secrets `GA_MEASUREMENT_ID` and `GA_API_SECRET` (see [RELEASING.md](RELEASING.md)). The API secret ships inside the public extension, as it must for any client-side Measurement Protocol use, so treat it as low-sensitivity. If someone spams fake events with it, rotate it and release a new version.

## Checking the Setup

```bash
GA_MEASUREMENT_ID=G-XXXXXXXXXX GA_API_SECRET=xxxx npm run analytics:validate
```

This sends one sample of every event to Google's validation endpoint (nothing reaches your reports) and prints any problem Google finds. The validation endpoint does not check the API secret. To confirm the whole path, build with real credentials, load the unzipped `dist/envvars-<version>/` folder in `chrome://extensions`, use the popup, and watch **Reports → Realtime** in Google Analytics.

## Useful Reports

- **Feature adoption:** Explore → Free form, rows = Event name, values = Event count and Total users.
- **Scan failures:** filter `scan_completed` by `result = error`, broken down by `error_type`. `restricted_page` means people opened the popup on `chrome://` pages, the Web Store or `file://` URLs.
- **Frameworks scanned:** `scan_completed` by `framework`.
- **Release adoption:** Total users by "Extension version (user)".
- **Install and update counts:** `extension_installed` and `extension_updated` by `extension_version`. Uninstalls and the overall install base are in the Chrome Web Store Developer Dashboard, not GA.

Opt-outs cannot be measured: the extension sends nothing once a user turns analytics off.

## Adding an Event

1. Add it to `EVENT_SCHEMA` in `analytics.js`, with enum, count or version validators only. Never add a free-text parameter.
2. Call `trackEvent('name', { ... })` where it happens in `popup.js`.
3. Add a sample to `SAMPLES` in `scripts/validate-analytics.js`. The script refuses to run if any event lacks one.
4. Add a unit test, run `npm run test:unit`, and run `npm run analytics:validate`.
5. Register any new parameter as a custom definition in Google Analytics.
6. If it collects a new kind of information, update the privacy policy (all copies) and the Chrome Web Store privacy practices.
