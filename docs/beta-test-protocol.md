# Current local tester checklist

This is an execution checklist, not a completed human/native acceptance record. Use the supplied artifact and matching SHA-256/manifest receipt; no new qualified ZIP is asserted. Installation and update steps are in [the tester guide](tester-beta-guide.md). Test owned synthetic fixtures only; rebuilding is not required.

## First run

- Verify the supplied artifact receipt, extract the root containing manifest.json, load unpacked and pin the existing extension.
- Open the supplied standalone checkout.html and clean.html, or optionally run Python3 server.py in their folder for the fixed 127.0.0.1:8765 /checkout and /clean routes.
- For file HTML, use Chrome's file toggle when needed and explicitly approve Analyze for the current document. File mode never scans automatically and never saves findings.
- Use Analyze once. Compare accepted signal, saved and page-only counts; grouped excerpts still count individually. Expand all excerpts and verify each reason/advisory and not-saved label.
- Click Show on page, Collapse/Open and Dismiss; confirm checkout controls, values and submission remain unchanged. A stale, hidden or unprovable source reports Source unavailable. Zero results are not a safety guarantee.

## Advanced acceptance: record actual results separately

- Exercise exact-site app consent plus Chrome capability, explicit future-site approval, Global Off, exclusions and per-site revoke. Chrome permission alone must not authorize app scanning.
- Check one proven selected offer with multiple excerpts, two distinct offers, legacy/page-only mixtures, dynamic updates and source staleness. Rich/ambiguous/offscreen/unknown-paint cases may abstain. Frames/shadow roots and unsupported language/contexts are outside coverage.
- Check automatic web acknowledgement/counts, popup closure, file acknowledged-card lifetime, navigation, Off/revoke/source-action cleanup, 44px targets, keyboard/focus, light/dark and narrow layouts.
- Confirm only eligible web legacy findings enter unconfirmed history. All four newer categories and all file findings remain page-only. Explicit subscription confirmation is separate and never changes billing.
- Preserve extension ID/folder/data for approved update tests. Use a separately approved compatible rollback; never uninstall to hide migration failures. Runtime-folder backups do not back up extension storage.
- Record exact artifact hashes, browser/OS, synthetic fixture ID and genuine observed consent/denial. ChromeOS/native extension/human/rollback gates remain pending until executed; unit or rendered-stub passes cannot close them.
