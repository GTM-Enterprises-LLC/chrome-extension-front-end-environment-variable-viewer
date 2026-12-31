# Releasing EnvVars

Pushing a version tag releases the extension. GitHub Actions tests it, builds the zip with the analytics credentials, uploads it to the Chrome Web Store, submits it for review, and creates a GitHub release.

```
PR ──► CI (tests, package build) ──► merge ──► git tag v3.6.0 ──► Release workflow
                                                                   ├─ build: tests, tag = manifest version, zip with GA credentials
                                                                   ├─ chrome-web-store: upload + submit for review
                                                                   └─ github-release: release with zip and CHANGELOG notes
```

## Each Release

1. On a branch, set the new version in **both** `manifest.json` and `package.json` (Chrome Web Store requires it to be higher than the published version).
2. Add a `## [x.y.z] - YYYY-MM-DD` section to `CHANGELOG.md`. Its text becomes the GitHub release notes. Optionally update "Recent Updates" in `CHROME_WEB_STORE.md`.
3. Open a pull request. CI runs the unit tests, builds the package, and runs the analytics end-to-end test in Chromium. If the versions or changelog disagree, CI fails. Download the `envvars-extension` artifact from the CI run to smoke-test the build.
4. Merge, then tag the merge commit on `main`:
   ```bash
   git checkout main && git pull
   git tag v3.6.0 && git push origin v3.6.0
   ```
5. Watch the **Release** workflow in the Actions tab. If the `chrome-web-store` environment has required reviewers, approve the upload there.
6. Google's review usually takes a few days and can take a few weeks. Check its status in the Developer Dashboard.

If only the `github-release` job fails, use **Re-run failed jobs**: it does not upload to the store again.

## Publish Types

Set the repository variable `CWS_PUBLISH_TYPE`, or choose one when running the workflow by hand:

| Type | What happens |
|------|--------------|
| `DEFAULT_PUBLISH` (default) | Submitted for review and published as soon as Google approves it |
| `STAGED_PUBLISH` | Submitted for review; after approval it waits until you press Publish in the dashboard |
| `NONE` | Uploaded as a draft only; submit it from the dashboard yourself |

## One-Time Setup

### 1. Google Analytics

Follow [ANALYTICS.md → Google Analytics Setup](ANALYTICS.md#google-analytics-setup-one-time) to get a Measurement ID and API secret.

### 2. Chrome Web Store API (service account)

The workflow uses the Chrome Web Store API v2 with a Google Cloud service account, which does not expire the way OAuth refresh tokens can.

1. In the [Google Cloud Console](https://console.cloud.google.com/), create or pick a project and **enable the Chrome Web Store API**.
2. **IAM & Admin → Service Accounts → Create service account.** It needs no roles. Open it, then **Keys → Add key → Create new key → JSON**, and download the key file.
3. In the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole), open **Account** and add the service account's email address. A publisher can have only one service account.
4. Note your **publisher ID** (Dashboard → Publisher → Settings) and the extension's **item ID** (the 32-character ID on the item's Package page or in `chrome://extensions`).

The API can only upload and publish. Store listing text, screenshots and the **Privacy practices** tab must still be edited in the dashboard.

### 3. GitHub secrets and variables

With the [GitHub CLI](https://cli.github.com/), from the repository folder:

```bash
# Analytics credentials (repository secrets, used by the build job)
gh secret set GA_MEASUREMENT_ID          # paste G-XXXXXXXXXX
gh secret set GA_API_SECRET              # paste the API secret

# Chrome Web Store (the key is an environment secret, so environment protection rules apply)
gh api -X PUT repos/{owner}/{repo}/environments/chrome-web-store
gh secret set CWS_SERVICE_ACCOUNT_KEY --env chrome-web-store < path/to/service-account-key.json
gh variable set CWS_PUBLISHER_ID --body "<publisher id>"
gh variable set CWS_ITEM_ID --body "<item id>"
gh variable set CWS_PUBLISH_TYPE --body "DEFAULT_PUBLISH"   # optional
```

Then delete the downloaded key file. To approve every upload by hand, add yourself as a required reviewer under **Settings → Environments → chrome-web-store**.

## Before Releasing 3.6.0

3.6.0 is the first version that sends data, so do these in the Developer Dashboard **before** pushing the tag. Otherwise the review may reject it for undisclosed data collection:

1. Update the privacy policy hosted at https://gtmenterprisesllc.com/privacy-policy-envvars to match `PRIVACY_POLICY.md`.
2. Update the **Privacy practices** tab as described in [CHROME_WEB_STORE.md → Privacy Practices Tab](CHROME_WEB_STORE.md#privacy-practices-tab-developer-dashboard): declare **User activity**, add the `storage` permission justification, and re-certify.
3. Update the store description's Security & Privacy section from `CHROME_WEB_STORE.md`.

## Before Releasing 3.7.0

3.7.0 adds the review request and its `review_prompt` event, so before pushing the tag:

1. Update the hosted privacy policy again to match `PRIVACY_POLICY.md` (new "Review requests" item and on-device counts).
2. Update the `storage` justification on the **Privacy practices** tab from `CHROME_WEB_STORE.md`. No new data type needs declaring; it is still **User activity**.
3. Register `action` and `ask_number` as event-scoped custom dimensions in Google Analytics (see [ANALYTICS.md](ANALYTICS.md#google-analytics-setup-one-time)).
4. Merge to `main` first: GitHub only offers the issue forms from the default branch, and the popup's Feedback button points at them.

## Releasing by Hand

```bash
GA_MEASUREMENT_ID=G-XXXXXXXXXX GA_API_SECRET=xxxx npm run package
```

Upload `dist/envvars-<version>.zip` in the Developer Dashboard, or run the publish script locally with the same environment variables the workflow uses:

```bash
CWS_SERVICE_ACCOUNT_KEY="$(cat key.json)" CWS_PUBLISHER_ID=... CWS_ITEM_ID=... \
  node scripts/publish-cws.js dist/envvars-3.6.0.zip --publish-type STAGED_PUBLISH
```

## Troubleshooting

- **"Release from tag vX.Y.Z"**: the tag does not match `manifest.json`. Delete the tag (`git push origin :refs/tags/vX.Y.Z`), fix the version, and tag again.
- **Upload failed: version must be higher**: the version is already published or uploaded. Bump it.
- **Publish failed, item already in review**: wait for the current review, or cancel it in the dashboard, then re-run the workflow for the tag (Actions → Release → Run workflow → pick the tag).
- **Could not get an access token**: check that the Chrome Web Store API is enabled in the Cloud project, the key is the whole JSON file, and the service account email is added in the Developer Dashboard.
- **Publish fails after changing visibility in the dashboard**: publish once by hand with the new visibility; later API publishes then work.
