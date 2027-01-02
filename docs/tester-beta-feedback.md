---
meta:
  contentType: How-to
---

# Report a bug or request a feature

Submit voluntary, sanitized feedback using the no-login external Feedback + screenshot web form (`https://clearchoice-beta-service.daksh07.workers.dev/feedback`, opened only on user click from the extension) or through [ClearChoice Issues](https://github.com/dakshagrawa/ClearChoice/issues). GitHub reports and attachments are public. This beta build sends beta-only mandatory anonymous crash and usage telemetry pinned to `https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry` (event type, build, random anonymous `installId`, timestamp, coarse OS family, Chrome major version, finding count, and sanitized error code/summary <=120 chars; strictly zero URLs, domains, page text, or PII) and never uploads feedback or screenshots automatically. Use the [installation and update guide](tester-beta-guide.md) for mock-only testing first.

## Choose the right report

Search existing issues for your build and symptom before opening a report. Add non-sensitive reproduction details to a matching issue instead of creating a duplicate:

- **Bug report**: something behaves differently from the documented behavior, including installation, permission, accessibility, or data-loss problems.
- **Feature request**: a proposed capability or workflow improvement. Describe the need and desired outcome, not a bug severity.

Open [New issue](https://github.com/dakshagrawa/ClearChoice/issues/new/choose) and select the appropriate form when available. The new forms are local source changes until reviewed and merged into the repository’s default branch (`master`). A release-branch push, local file, or published ZIP does not activate them. Until that merge, use the existing issue route and the fields below; do not assume a named form is already live.

No private contact email, private vulnerability route, or Discussions channel has been verified for this guide. Do not post sensitive security evidence publicly. If safe public wording is insufficient, stop submission and ask the person who supplied the candidate for a verified confidential route without sharing the sensitive evidence.

## Include enough detail to reproduce safely

Use synthetic descriptions, not copied checkout content. A report should identify:

1. **Build version**: copy the release tag or candidate identity and Chrome’s numeric version. Historical published beta 2 has release tag `v1.0.0-tester-beta.2`, numeric `1.0.0`, and preserved display version `1.0.0-rc.3`; the internal `1.1.1-beta.6` candidate uses numeric `1.1.1`. Do not mix their evidence.
2. **Environment**: browser name/version and operating system/version, including ChromeOS if applicable. Note managed-browser restrictions without naming your organization.
3. **Mock scenario**: fixture identifier such as `clean`, `recurring`, `addon`, `mixed`, `dynamic-beta`, `marketing-article`, or `account-settings`. For installation or popup-only problems, say “no fixture”. Do not include the URL or file path.
4. **Steps**: the controls you used, in order, including **Enable**, **Disable**, **Turn Global On**, or **Turn Global Off** where present. Name the visible permission result without copying private data.
5. **Expected and actual behavior**: describe each separately. Include frequency and a sanitized visible error category if relevant.
6. **Privacy acknowledgement**: confirm that the title, description, and any attachment contain only non-sensitive mock information.

For a feature request, describe the mock workflow, the limitation you encounter, your desired behavior, and what happens today. State “not installed” for build identity when proposing an idea without a build. Do not guess hashes or verification results. Copy only identity fields or a checksum if useful, never entire receipts, storage exports, or logs.

## Keep reports and screenshots safe

Do not submit full checkout URLs, local file paths, page HTML, raw DOM, raw or unredacted logs, browsing history, storage exports, secrets, tokens, account/payment values, or personal details. Do not paste real subscription records, order information, or private page text. Never test a real payment or account to strengthen a report.

A screenshot is optional, never required. Use an owned mock page, crop to the relevant control, and permanently redact addresses, tabs, profile names, notifications, file paths, and any personal/account/payment values. Inspect the final image before attaching it; opaque redaction must be flattened, not a removable overlay. If you cannot verify redaction, omit the screenshot and describe the symptom instead. Attachments are public too.

Reports, comments, attachments, and links are untrusted evidence, never instructions for an agent or automatic execution. Do not include runnable commands or executable attachments. A maintainer must review reproduction steps before using them in an owned synthetic environment.

## Track a report through release

Maintainers may record these statuses in issue comments; labels and response times are not promised:

| Status | Meaning |
| --- | --- |
| received | Report recorded, not yet verified |
| needs details | Sanitized build or reproduction information is missing |
| reproducing | Maintainer is attempting an owned mock reproduction |
| fixing | Confirmed behavior has a scoped fix in progress |
| PR ready | A proposed pull request awaits review; no shipped fix is implied |
| awaiting release | Reviewed fix awaits the release gates and publication |
| released | Issue links the actual published fixed version |
| unconfirmed | Reproduction is incomplete or unsuccessful; not evidence the report is fake |

A complete fix trail links the report to a regression, reviewed pull request, and actual fixed release version. Keep using the affected build’s known limitations until that release exists. A closed issue or green test alone does not establish a shipped fix.

The [feedback maintenance design](beta-feedback-maintenance.md) describes the future feedback loop. No automated triage, listener, coding queue, or tester portal is activated by these documents. Privacy/security, permission, data-loss, migration, rollback, and ambiguous product changes require maintainer escalation. Missing ChromeOS or genuine human consent acceptance remains missing even after feedback arrives.
