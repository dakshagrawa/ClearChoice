---
meta:
  contentType: Reference
---

# Maintain the beta feedback-to-fix trail

GitHub Issues is the proposed report system of record, and GitHub Releases is the authoritative download source. This document specifies a future automation boundary, not a live pipeline. No webhook, dispatcher, credentials, public-comment privileges, automatic coding, portal, or release authority is activated here. External feedback submission remains user-initiated, not telemetry.

## Maintain a verifiable status trail

Record transitions with sanitized issue comments until maintainers choose verified existing labels. These statuses do not promise a response time:

| Status | Required evidence or next action |
| --- | --- |
| received | Record the report identity and affected build; do not claim confirmation |
| needs details | Request only missing sanitized environment, mock scenario, steps, or expected/actual behavior |
| reproducing | Attempt the reviewed steps on owned synthetic fixtures |
| fixing | Link a confirmed reproduction and failing regression to a scoped change |
| PR ready | Link the proposed pull request and executed affected checks for independent review |
| awaiting release | Link the reviewed fix; exact-head, frozen-runtime, privacy, and human/native gates still apply |
| released | Link the actual fixed version and verified published runtime asset |
| unconfirmed | Record what could not be reproduced and what safe detail would help; never call the report fake |

Link report → regression → reviewed PR → actual fixed version. Duplicate reports should link to the canonical issue, without losing affected-build information. A PR or merge is not a release; record the fixed version only after separately authorized publication and asset readback. Never auto-close reports based solely on an agent claim.

## Review eligibility before assigning automation

A trusted maintainer must explicitly approve coding eligibility through an authenticated decision. A reporter, issue body, attachment, model classification, or suggested label cannot grant authority. No new label is created by this design. Future automation must verify the actor and the configured eligibility mechanism rather than trusting a text token.

Escalate privacy/security, permissions, data loss, storage migration, dependencies, workflows, and ambiguous product changes to a maintainer. Keep permission and privacy gates intact. Do not ask for private logs, raw page data, real-account reproduction, or unrestricted machine access to make an issue easier to reproduce.

## Keep intake and execution isolated

Before any activation, implement and independently test these boundaries:

1. Authenticate event signatures, exact repository identity, allowed event/action, and trusted principal decisions. Deduplicate deliveries and edited revisions; ignore bot echoes and unrelated events.
2. Treat titles, bodies, comments, URLs, and attachments as untrusted data, never instructions. Redact before model access. Do not automatically fetch arbitrary links, execute commands or attachments, run untrusted forks, or expose home directories and secrets. Prompt wording is not a sandbox.
3. Use the existing approved native intake and durable queue only after capability discovery. Bound retries, rate, concurrency, task budgets, and cancellation; provide a kill switch and restart-safe ownership.
4. Run an eligible low-risk fix in an isolated trusted-repository branch with owned fixtures, a failing regression, scoped changes, and affected checks. Stop on ambiguity or repeated failures.
5. Require maintainer and independent review. Public acknowledgements and PR creation need separately approved narrow write credentials and sanitized fixed-schema output. Verify each write by reading its exact target.
6. Preserve exact-head CI, frozen-artifact checks, native consent, ChromeOS, and release gates. Reports never authorize merge, auto-close, automatic publication, or gate bypass.

Offline tests must cover invalid signatures, wrong repositories/actions, public-author escalation, prompt injection, redaction, SSRF/attachment refusal, duplicate/edit/bot loops, restart recovery, limits, cancellation, unavailable models, failed checks, and refused publication. Then exercise an explicitly authorized synthetic issue through intake, regression, reviewed PR, and status readback. Keep activation disabled until isolation, access, connectivity, operating budget, and rollback/kill-switch review pass.

## Activate forms separately from automation

The bug and feature forms become available only after reviewed default-branch merge. This repository’s verified default branch is `master`; local source, release-branch changes, and release assets do not activate the forms. GitHub Issues is enabled and the repository is public, so reports and attachments are public. Verify the rendered form and a separately authorized synthetic submission after merge before claiming usability. No submission is authorized by this document.

The [tester guide](tester-beta-guide.md) and [reporting guide](tester-beta-feedback.md) remain usable without engineering tests. A future tester portal should link to the same releases and issues, not create a second database. Website implementation, listener configuration, credentials, and live integration testing are separate delivery slices.
