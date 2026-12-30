---
meta:
  contentType: How-to
---

# Try the supplied ClearChoice candidate locally

Use the runtime archive or unpacked folder supplied for this specific handoff, with its matching manifest/version and SHA-256 receipt. This guide does not announce a new ZIP, version, hash, release qualification or passing human/native consent. ChromeOS, native extension capability, update/rollback and human acceptance still require candidate-specific evidence. Test only owned synthetic checkouts.

## First run

1. Compare the supplied archive's SHA-256 with the supplied receipt before extracting. Check the manifest/version inside the extracted runtime against that same receipt. Ask for the matching files if anything differs; do not rebuild a QA artifact yourself or substitute a historical download.
2. Extract to a stable local folder. The selected load root must contain `manifest.json` directly, rather than another enclosing archive folder. In Chrome open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select that root. Pin ClearChoice through Chrome's Extensions menu.
3. Use the separately supplied standalone fixture folder containing `checkout.html`, `clean.html` and `server.py`. No repository, Node installation or extension build is needed. Either open the owned HTML files locally, or optionally run `python3 server.py` from that fixture folder and visit `http://127.0.0.1:8765/checkout` and `/clean`. The optional server has fixed loopback routes; it does not serve arbitrary files. Keep the terminal open, then stop it with Ctrl+C.
4. For local HTML only, enable Chrome's **Allow access to file URLs** toggle on the extension card when the supplied test calls for it. Then open ClearChoice and use its explicit file Analyze/approval flow for the current document. The Chrome toggle is browser capability, not application consent. File scanning is never automatic.
5. On the intended mock page, open the toolbar popup and choose the one **Analyze** action. Positive web results appear on the page; zero-result web analysis leaves no empty findings panel. File analysis instead displays a document-only status card, including its explicit “No matching signals in inspected content” message when the result is empty; file findings are not saved. Check the separate found/saved/page-only counts. Counts describe accepted signals, including multiple signals grouped under one proven selected offer; UI group count is not finding count. Zero is not a safety guarantee.
6. Expand each excerpt. Findings emit structured-only summaries (`#533` closed) with zero verbatim page text stored. A row marked **Page-only observation — not saved** is temporary. **Show on page** intentionally scrolls and outlines its original accepted live source element without changing controls or submitting anything. If the source changed, became invisible or cannot be proven, expect **Source unavailable**. Collapse/Open and Dismiss should be usable by keyboard. Page-only dismissal is local to that document.

All file findings are document-only and not saved, including otherwise legacy-compatible findings. On web pages, only legacy-compatible recurring-charge and preselected-paid-option findings can enter unconfirmed local review history. Cancellation conditions, disclosed fees, visible deadlines/countdowns and measured choice-size differences are always page-only. A notice is not proof of a subscription or wrongdoing. Nothing cancels billing.

## Optional automatic detection and separate approvals

Chrome website access and ClearChoice application consent are separate. Manual Analyze needs temporary active-tab access, not automatic opt-in, and still respects Global Off and exclusions. **Enable detection for this site** approves the exact HTTP(S) origin, including its port. Inspect any native Chrome access prompt and deny it if unintended. Permission presence or a missing new prompt is not proof of fresh human consent.

**Allow website access once** is optional broad browser capability; “once” means setup, not temporary access. It does not approve sites or future sites in ClearChoice. **Approve future sites automatically** requires a separate explicit choice; the default asks per site. Global Off and exclusions block analysis. Per-site Disable/revoke removes the app grant; Chrome may retain broader website access, which can be removed in Chrome settings. Do not bypass managed policy or grant broader access to force a test to pass.

## Advanced acceptance, kept separate from first run

Use supplied mock scenarios to check dynamic changes, separate selected offers, multiple excerpts for one proven offer, page-only/saved mixtures, source staleness, popup closure, navigation, Off/revoke cleanup, keyboard/focus, light/dark and narrow layouts. Report unsupported cases rather than forcing detection. Rich or ambiguous offers, offscreen or unknown glyph paint, sensitive contexts and non-English pages may abstain. Frames and shadow-root content are not inspected. These limits and false positives/negatives remain; synthetic results do not certify general recognition.

Retained history is unconfirmed observation history. **Review as subscription** opens a draft only from an eligible retained finding; **Save subscription** is an explicit local confirmation. Mark reviewed, saving/deleting records, or removing the extension never changes actual billing. Use only synthetic records and never enter account/payment details.

## Update and rollback without uninstalling

Preserve the existing extension ID, stable runtime folder and synthetic data. Close mock pages, record the old artifact identity and back up the runtime files separately. A folder backup is not a Chrome storage backup; export local `chrome.storage.local` data using the checksummed backup script in [Install, update, and recovery](install-update-recovery.md) before updating. For an approved forward update (such as `1.1.0-tester.5`, `1.1.1-beta.1`, `1.1.1-beta.2`, or `1.1.1-beta.4` to `1.1.1-beta.5`), verify the supplied replacement against its receipt, replace the complete runtime in the same folder, and **Reload** the existing card in `chrome://extensions`. Check identity, settings and synthetic records afterward.

In-place downgrade is unsupported for this private beta and is not qualified merely because a previous folder exists. Use only the supplied, approved compatibility/recovery procedure and matching artifacts; stop on unexpected data or policy changes. Recovery from a backup uses a fresh disposable profile. Keep the original installation intact because Chrome may delete local data or create a different extension ID. Native/human migration and rollback remain pending until independently verified.

## Historical release identity and feedback

The published [v1.0.0-tester-beta.2 release](https://github.com/dakshagrawa/ClearChoice/releases/tag/v1.0.0-tester-beta.2) contains the historical runtime archive `ClearChoice-v1.0.0-tester-beta.2-unpacked.zip`, with `version_name` `1.0.0-rc.3`. The release's Source code (zip) is not the runtime archive. These historical artifacts and evidence do not qualify the supplied local candidate. No new release download is promised here.

For failures, stop and report the supplied build/receipt identity, fixture identifier and sanitized error category using [the feedback guide](tester-beta-feedback.md). Do not include checkout URLs, file paths, screenshots with private text, account or payment information. This beta build includes beta-only mandatory anonymous crash and usage telemetry pinned to `https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry` (zero URLs, domains, page text, or PII); human Linux Chromium and ChromeOS acceptance remain pending. The optional Feedback button opens the no-login external web form (`https://clearchoice-beta-service.daksh07.workers.dev/feedback`) only on user click. Administrator restrictions and unresolved artifact identity are reasons to stop, not bypass gates.
