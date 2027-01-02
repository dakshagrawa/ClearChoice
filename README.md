# ClearChoice 1.1.1-beta.6 internal tester candidate

## License and contributions

Copyright (c) 2026 Daksh Agrawal. ClearChoice is **proprietary and source-available, not open source**. Personal, noncommercial evaluation, controlled beta testing, and preparing contributions are permitted only as described in [LICENSE](LICENSE). Reuse in another product, commercial exploitation, and redistribution outside those permissions require prior written permission. GitHub viewing/forking rights, applicable law, prior valid grants, and third-party licenses remain unaffected. Issues and PRs are welcome under [CONTRIBUTING.md](CONTRIBUTING.md).

This is the unreleased `1.1.1-beta.6` internal tester candidate, not release-ready or published. Notices are advisory-only; false positives and false negatives remain possible. ClearChoice makes no legal, compliance, safety, or deceptive-site conclusion and does not automate purchases, payments, account actions, cancellations, refunds, or form submission. Chrome Web Store review and submission are future separate work, not complete. Production acceptance remains blocked; human Linux Chromium and ChromeOS acceptance remain PENDING. See [production readiness](./production-readiness.md). Package/display identity is `1.1.1-beta.6`; Chrome numeric version is `1.1.1`, advancing beyond the prior `1.0.0`, `1.1.0` (`1.1.0-tester.5`), and `1.1.1-beta.4` identities. This is not a stable release.

The popup is 520px wide, uses light/dark design tokens, and makes **Analyze** the primary action. Subscriptions appear before history; explanations expand through a keyboard-focusable summary. These changes refine existing behavior and do not establish final polish or stable approval.

## Analyze and opt in

Manual **Analyze** uses temporary `activeTab` access and needs no automatic-scanning opt-in. Required permissions remain exactly `activeTab`, `scripting`, and `storage`; mandatory `host_permissions` is empty. Optional host declarations are exactly `http://*/*` and `https://*/*`; there are no static content scripts or new named permissions. Technical HTTP(S) eligibility does not authorize real purchases, accounts, or live-merchant testing: automated and tester checks remain mock-only.

**Enable detection for this site** approves one canonical exact HTTP(S) origin (scheme, hostname, and port) through a trusted popup action. Chrome website access and application approval are separate. Optional **Allow website access once** requests native Chrome access for both schemes; once means setup, not temporary access. This broad browser capability does not approve current or future sites. A later site Enable must still be explicit. Supported analysis covers accessible top-level English consumer checkout text; frames and shadow roots are uninspected. Zero findings is not a safety guarantee. Account, login, payment-sensitive, restricted, and unsupported pages remain excluded.

Per-site Disable durably revokes the application detector grant and registration. Removing an exact permission may leave broad Chrome access: the popup distinguishes detection disabled from website access remains. Remove browser access through Chrome Settings when needed; browser access alone never enables the detector.

A trusted site Enable starts a worker-owned operation bound to the sender, origin, and tab. When Chrome permission is needed, native Allow completes the browser-access step, not a separate site approval. If permission already exists, `SITE_ENABLE` with `origin` and `tabId` checks actual permission and retains target/ownership fences. Popup closure does not own completion. Arbitrary `permissions.onAdded` events and persisted pending consent cannot enable detection.

Unexpected worker termination or lost operation state can leave browser access without detection. Reopen the popup to inspect status, or remove site access in Chrome Settings. Recovery must report an unknown outcome truthfully; permission presence alone must not replay Enable or be treated as an application grant. Permission, registration, and storage steps are not an atomic transaction.

Automatic panels appear only after an accepted worker acknowledgement for a positive finding. Zero findings and unsupported pages stay quiet on-page; badge/popup status carries the outcome. Manual zero-findings analysis also leaves no empty findings panel or Cancellation Help footer. Analyze and Restore do not change checkout controls or submit forms.

## Review and subscriptions

Legacy-compatible saved web observations enter **Needs review**; ClearChoice never automatically confirms a subscription. Automatic observation and **Mark reviewed** do not confirm or create a subscription. You can create, read, edit, and delete local confirmed subscriptions manually. **Review as subscription** opens a draft from your own source finding ID; ambiguous values remain blank. **Save subscription** explicitly confirms the observation and creates a local subscription. Duplicate source-finding protection and refresh invalidation prevent stale review submissions. Merchant, amount, currency, cadence, and optional notes are normalized and screened user-entered fields, not account or payment details. Do not enter identifying, account, or payment information. If a manual Create acknowledgement is lost, inspect the list before retrying: a retry can create a duplicate.

## Local data, beta telemetry, and Cancellation Help

All page data stays local. ClearChoice has no accounts, no page-data uploads, no sync, no remote configuration, and no cloud guide service. This beta build includes **beta-only mandatory anonymous crash and usage telemetry** pinned to `https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry`, sending only event type, build, random anonymous `installId`, event timestamp, coarse OS family, Chrome major version, finding count, and (on worker errors) error code plus a sanitized error summary (<=120 chars), with zero URLs, domains, page text, or PII. It is isolated behind `BETA_TELEMETRY_ENABLED` for removal or opt-in before any Chrome Web Store release. A no-login external Feedback + screenshot web form (`https://clearchoice-beta-service.daksh07.workers.dev/feedback`) opens only on user click. #533 is **CLOSED via structured-only summaries**: findings emit fixed-template summaries with zero verbatim page text stored, and **Show on page** highlights the live source element. Analysis excludes typed input, textarea, select, and contenteditable values. A sensitive-looking static context or finding candidate is discarded whole, not redacted and retained. Screening rejects email, payment-card/PAN/masked-card, account/bank/routing-number, CVV, and security-code patterns.

Current live finding transport is v3: each privacy-screened excerpt uses exact `kind`, `reason`, and `screenedExcerpt` tuples, without hash or ordinal in the payload. The envelope contains version, request, and authorization metadata. Ordinary HTTP pages may lack SubtleCrypto; the worker computes genuine SHA-256 fingerprints and occurrence ordinals before serialized store reads and writes. Explicit file-message wrapper v2 remains distinct, as does strict legacy v2 validation/compatibility; neither makes v2 the current live finding transport. The worker derives the canonical origin from validated sender context; the worker owns record IDs, first/latest-seen timestamps, and review status. The popup receives screened record fields (ID, canonical origin, kind/reason, excerpt, first/latest-seen timestamps, and review status) without the fingerprint or ordinal. There are no raw URL paths, queries, selectors, HTML, or form values in those messages or local records.

Current live transport uses v3 screened candidates inside explicitly versioned web/file requests; legacy v1/v2 validators remain strict. The worker independently projects only compatible legacy web findings into unchanged retained storage. Acknowledgements distinguish accepted signals, saved signals and page-only positions without echoing evidence. All four newer categories (cancellation condition, disclosed fee, visible deadline/countdown and measured choice-size difference) are page-only; all file findings are document-only and never saved. Private source Elements, raw source snapshots and offer-group index arrays stay in the content document and never enter messages, receipts or history. After acknowledgement and current-source screening, only exclusive selected-offer ownership can join legacy signals under one issue; unrelated or new-kind signals stay separate. Each excerpt retains its own advisory/reason, not-saved label when applicable and explicit Show on page action. Finding/receipt counts count signals, not view groups. Stale or unprovable glyph/source state returns Source unavailable; source actions never scan, save or change checkout controls.

The worker stores at most 500 retained observations in `chrome.storage.local`. Retention choices are 7/30/90/Never days, with 30 days by default. Expiry uses the UTC cutoff and `latestSeen`; Never disables age expiry, not the cap. Confirmed subscriptions stay until you delete them, independently of observation expiry. Settings, grants, dismissal state, and bounded duplicate receipts also stay local.

**Cancellation Help** runs only when you click it and only from a retained, unexpired source observation's canonical origin. The bundled catalog contains four exact Netflix/Spotify origins with official guides; a known-origin fallback can show the source origin instead. A manually entered merchant name never selects a provider. Expired or deleted source observations supply no link. A second HTTPS anchor click makes the browser navigate to the provider article or known source origin; this user-initiated browser navigation is not an extension service upload. The extension does not cancel anything. Deleting a local subscription does not cancel billing.

Catalog metadata was reviewed September 29, 2026; official articles were rechecked September 30 in Task 14. Provider instructions can change. The catalog is bundled, not fetched from a server.

## Contributor checks

Contributors need Node **24** (currently verified: **Node 24.21.0**); `.nvmrc` pins the same major.

```sh
npm ci
npm test -- --run --maxWorkers=2
npm run lint
npm run build
npm run e2e -- --workers=1
npm run package:unpacked
npm run verify:archive
npm audit --omit=dev
```

Run bounded unit and native browser tests before packaging the final candidate. Commands are instructions, not a claim that every check passed. `npm run package:unpacked` rebuilds: do not run it after human attestation. `npm run check:beta` then validates the existing archive and marker, not a rebuilt artifact.

Loopback HTTP mock fixtures are technically eligible for separate exact-origin Enable approval; this does not establish genuine human/native consent. Reserved `.test` browser harness origins map locally with pregranted Chrome permissions. They are automated setup, not genuine human consent. Do not use live account or payment checkouts to work around fixtures.

The frozen onboarding R2 snapshot reported 1197 unit tests and 24 native Linux Chromium 141 tests, plus lint, types, audits, and package checks. Its host capability setup was synthetic, not genuine human/native Allow consent or ChromeOS verification. Later Disable post-await guards passed 159 popup tests. Subsequent bounded core/corpus checks passed 127 tests. The independent synthetic corpus has 32 cases (12 true positives, 20 true negatives, zero false positives or false negatives) and 10 privacy controls with zero accepted findings after bounded whole-label exceptions were repaired. These are synthetic coverage results, not general accuracy or final-candidate proof. New source still needs integrated artifact freezing, full gates, CI, independent review, and actual ChromeOS/human consent. Human QA remains stopped; no stable approval or publication is claimed.

Global Off, explicit future-site approval and exclusions are wired into runtime authorization. Chrome capability remains separate from app consent. Explicit current-document file analysis requires its own approval and Chrome file capability; it is never automatic and stores no file findings or paths. A file document is not treated as an HTTP(S) origin grant. Migration and rollback policy remain PENDING, not approved. ChromeOS verification and genuine human native Allow/Deny consent remain PENDING. Final artifact freeze, integrated full gates, CI, independent review, and publication remain BLOCKED/PENDING; this identity does not approve them.

Read [privacy](PRIVACY.md), [architecture](docs/architecture.md), and [release gates](docs/beta-release-checklist.md). The [existing manual protocol](docs/beta-test-protocol.md) still needs the Task 16B expansion. Feedback is optional and external; use [the sanitized template](docs/beta-feedback-template.md).

## Historical prototypes

**v0.1.0 and v0.2.0 are archived mock-only localhost fixture prototypes, not beta support.** Their preserved private releases are <https://github.com/dakshagrawa/ClearChoice/releases/tag/v0.1.0> and <https://github.com/dakshagrawa/ClearChoice/releases/tag/v0.2.0>. Use only their controlled localhost fixtures and the v0.2.0 historical [release checklist](docs/release-checklist.md); do not interpret either archive as real-site support, production readiness, or beta eligibility.

### Access and load an archived prototype

1. Sign in to GitHub with the repository-owner account or an invited collaborator account. If either private release link is unavailable, ask the repository owner to grant repository access; do not request a public copy.
2. Download the release ZIP, extract it locally, open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, and choose the extracted directory that contains `manifest.json`.
3. For the matching archived tag's controlled fixture server, check out that tag, run `npm ci`, then run `npm run serve:fixtures`. Follow the release notes for its exact local fixture route.
4. Use the archive only with that localhost fixture. Do not load it on third-party checkout pages or treat it as the current beta.

## External compliance references

Retrieved **2026-09-23**:

- <https://developer.chrome.com/docs/extensions/develop/concepts/activeTab>
- <https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts>
- <https://developer.chrome.com/docs/extensions/reference/api/scripting>
- <https://developer.chrome.com/docs/webstore/program-policies>

Chrome Web Store policy review and submission are future separate work, not complete.


Current handoff testing uses the supplied runtime plus its matching manifest/SHA-256 receipt and standalone HTML/Python fixture pack; no repository build is required for testers. See [the tester guide](docs/tester-beta-guide.md). Rich/ambiguous/offscreen/unknown-paint sources may abstain; frames and shadow roots are uninspected, English/eligible-context limits apply, and zero findings is not a safety guarantee. Human Linux Chromium and ChromeOS acceptance, extension consent, and rollback acceptance remain pending. No new qualified ZIP is announced.
