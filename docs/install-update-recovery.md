# Install, update, and recover ClearChoice 1.1.1-beta.6

Use a separate test profile and owned synthetic checkout fixtures. The Chrome numeric version is `1.1.1`. The display version is `1.1.1-beta.6`. Use the candidate’s `COVERAGE-AND-LIMITATIONS.md` for its exact commit and verification status. Human Linux Chromium and ChromeOS acceptance remain pending.

## Verify and install

1. In the supplied candidate directory, run `sha256sum -c SHA256SUMS.txt`. Keep the matching ZIP, manifest, fixture ZIP, and recovery helper together.
2. Extract `ClearChoice-v1.1.1-beta.6-unpacked.zip` to a stable local directory. Confirm `manifest.json`, `worker.js`, `content.js`, `popup/`, `onboarding/`, and `assets/` sit directly inside it.
3. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**. On ChromeOS, select the extracted directory in **My files**. Verify the displayed build and record the extension ID. Check that **Allow access to file URLs** starts Off.
4. To run the HTTP fixtures, extract the fixture ZIP and run `PYTHONDONTWRITEBYTECODE=1 python3 server.py` from its directory. Open `http://127.0.0.1:8765/checkout`, `/checkout/zero`, or `/clean`. On ChromeOS, the optional HTTP server uses Linux (Crostini). Directly opening the HTML files works for explicit file-only analysis.

## Back up before a forward update

Copy the previous runtime folder to a separate location. Export a separate Chrome storage backup using the following snippet in the old extension’s service worker console. Open it through the ClearChoice card’s **Inspect views: service worker** link on `chrome://extensions`.

```js
await (async () => {
  const stable = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(item => stable(item === undefined ? null : item)).join(',') + ']';
    return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort()
      .map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  };
  const data = await chrome.storage.local.get(null);
  if (!Object.keys(data).length) throw new Error('ClearChoice storage is empty.');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable(data)));
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  copy(JSON.stringify({
    format: 'clearchoice-backup-v1',
    exportedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version_name ?? chrome.runtime.getManifest().version,
    sha256,
    data,
  }, null, 2));
})();
```

Paste the copied JSON into a private local file and clear the clipboard. Keep the backup out of shared or synced folders and feedback reports. It can contain review excerpts, subscriptions, and consent preferences. Developer Tools access is required for export and recovery. A managed Chromebook may disable it.

## Replace a previous build in the same folder

Use this path for a forward test from `1.1.0-tester.5`, `1.1.1-beta.1`, `1.1.1-beta.2`, or `1.1.1-beta.4`.

1. Verify and stage the complete new runtime in a separate directory. Keep both backups from the previous section.
2. Close mock tabs and the popup, then close Chrome. Replace the old runtime contents with the staged runtime in the same loaded directory. Keep the directory path and profile fixed. Do not choose **Remove**.
3. Reopen Chrome and reload the existing ClearChoice card. Check that the extension ID matches, the display version is `1.1.1-beta.6`, and retention, history, subscriptions, and site exclusions are present. Because beta telemetry consent is per build, accept the one-time `onboarding/index.html` beta consent prompt for `1.1.1-beta.6` when prompted. If anything differs, keep the original folder backup and the storage backup intact and stop the update test.
4. In-place downgrade is unsupported. Recover the data separately using the fresh-profile procedure below. Removing an installed extension can erase its local storage. Loading from a different directory can create a different extension ID.

## Restore into a fresh disposable profile

Use a new profile with only the verified beta.3 extension loaded as a new installation. Keep the original profile and backup intact. Use the beta.3 `restore-backup.js` shipped alongside the ZIP. The helper checks the backup’s SHA-256 and validates the snapshot against the application’s storage schema before its single write. It refuses destinations with existing records, non-default settings, or unfamiliar storage keys. It preserves destination-only startup defaults and verifies the saved snapshot. The extension ZIP does not contain the helper.

1. In the new profile, close any checkout tabs and the extension popup. Open the new ClearChoice card’s **Inspect views: service worker** console.
2. Open the verified `restore-backup.js` file in a text editor and paste its entire contents into that console. This defines `ClearChoiceRecovery.restore`. Confirm you are in the new ClearChoice service worker console before running it.
3. Replace `{ /* paste backup here */ }` below with the entire backup JSON object, including its opening and closing braces. Run the resulting expression. Paste the JSON as the object argument to `JSON.stringify`; do not wrap it in a template literal.

   ```js
   await ClearChoiceRecovery.restore(JSON.stringify({ /* paste backup here */ }));
   ```

4. A successful command returns counts for restored subscriptions, review history, and receipts. On any error, keep the backup and use a new disposable profile for another attempt. Close DevTools, clear the clipboard, and reload ClearChoice. Confirm the restored records and settings in the toolbar popup. Existing retention rules apply on reload.
5. Browser permissions and registered content scripts are separate from the backup. For each mock site you want to resume after an extension-ID change, visit it, choose **Enable detection for this site**, and respond to Chrome’s prompt if shown. Keep deliberately excluded sites excluded. The separate **Allow website access once** setting requests broad HTTP(S) capability.

Restore over a profile that already has ClearChoice data is outside the supported beta.3 procedure. This is a DevTools recovery path for a spare profile. Managed devices without DevTools need a separate device or profile with the required capability.
