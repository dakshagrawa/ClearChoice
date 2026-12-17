# ClearChoice production v1 readiness

Target: 1.0.0. Candidate identity, if verified: 1.0.0-rc.1 (Chrome numeric 1.0.0). Base: 5bbeee7cd11d4fa1dc0a27a0c3dc4466ee7afa6e. Final production acceptance remains open. Human QA is stopped by user direction.

| Named requirement | Implementation evidence at base | Remaining acceptance gate |
| --- | --- | --- |
| Manual subscription create/read/update/delete | Existing store and popup regressions; audit found complete | Fresh units and packaged runtime CRUD/persistence |
| Explicit Save confirms reviewed finding | Existing provenance, duplicate and stale-review checks | Fresh units and packaged runtime |
| Opted-in supported English HTTPS checkout detection | Existing origin/generation/context checks | Fresh positive controlled-checkout runtime; genuine consent remains unverified |
| Local history, retention, review status | Existing bounded storage and expiry tests | Fresh units/runtime; stopped human retention acceptance |
| User-clicked public help from retained source | Existing exact-origin catalog and provenance checks | Fresh tests; stopped human guide acceptance |
| Authorization, privacy, storage provenance, challenge/grant generation and revocation | Existing strict negative regression contracts | Fresh units, revoke/error runtime and package policy |
| Source/package/archive identity and local install | Existing version mapping and verifiers | RC build, archive verification, checksums/source snapshot |
| Genuine human opt-in/revoke, retention, CRUD, guide, keyboard and integrity QA | Not established by automation | STOPPED; no request or replacement harness authorized |
| Exact-artifact beta/stable approval | Existing schema 7 gate requires clean commit and external human marker | Missing approval; dirty uncommitted RC cannot pass; preserve fail-closed contract |
| Final production promotion/publication/tag CI proof | Not complete | Parent review and unresolved acceptance; no commit/push/tag/publication authorized |

Existing audit is source inspection, not fresh execution. Synthetic browser tests do not prove consent. No perfection claim is possible. Execution results follow after this bounded cycle.

## Fresh execution — 2026-10-15

| Command/check | Actual result |
| --- | --- |
| `npm ci` using Node 24.21.0 | Failed: esbuild install `spawnSync …/esbuild EPERM` |
| Worktree-local `npm ci --offline --ignore-scripts` with copied lock cache | Passed: 188 packages added; lifecycle scripts skipped. Offline audit output is not current vulnerability proof. Temporary copied cache removed afterwards. |
| `npm test -- --run --maxWorkers=1 src` | 20 files / 601 tests passed; separate threads run also 601 passed. Product source unchanged by RC metadata. |
| `npm test -- --run --maxWorkers=1` on RC | 26 files passed, 9 failed; 748 tests passed, 90 failed (838 executed). One suite could not collect due to `spawnSync git EPERM`; this is not an 884-test pass. Wrapped in 180-second bound; completed in 61.83 seconds, exit 1. |
| RC metadata/documentation focused run | 32 passed, 4 failed; three `spawnSync git EPERM`, one child-command output assertion. Current privacy/documentation assertions passed. |
| `npm run lint`; `npx tsc --noEmit` | Passed at baseline and RC |
| `npm run build` baseline; `npm run package:unpacked` RC | Passed TypeScript, three Vite builds and dist static package policy; newly generated RC ZIP |
| `npm run verify:archive` | Failed: `spawnSync unzip EPERM`; ZIP acceptance remains blocked |
| `xvfb-run -a … npm run e2e -- --workers=1` | RC: 22 failed, 0 passed. Initial pre-build attempt also failed 22 (including missing dist). RC had built dist; failures include fixture `listen EPERM`, Chromium operation-not-permitted/closed targets, unavailable display sockets. No runtime positive/CRUD/persistence/revoke/error pass claimed. |
| `npm audit --json --fetch-retries=0 --fetch-timeout=20000` | Failed: registry DNS `EAI_AGAIN`; current full vulnerability status unverified |
| `npm audit --omit=dev --json --fetch-retries=0 --fetch-timeout=20000` | Exit 0, zero vulnerabilities, no runtime dependencies. Does not replace full network audit. |
| `npm run check:beta` | Correctly failed: missing deliberate local human-QA marker. No marker created. |
| `git diff --check` | Passed |

Full logs and exit codes are in `artifacts/production-v1/logs/`. Failed subprocess assertions and native checks remain parent verification requirements, not repaired harness requirements. No product defect or RED→GREEN product fix was justified. `src/` logic and existing release-gate implementations are unchanged. No demo changes imported.

## Candidate and install

This is an **unaccepted production candidate**, not final 1.0.0, approved beta, or a perfection claim. `package.json`, both lock identities, source/generated/packaged manifest and derived archive name use `1.0.0-rc.1` / Chrome numeric `1.0.0`. Historical 0.4.0-beta.1 checklist and evidence remain labeled historical; old invalid-version fixtures remain where independent of current candidate identity. Builders/verifiers derive current identity without release-contract changes.

Candidate ZIP, explicit source snapshot, per-file source identity, binding metadata and SHA256SUMS are in `artifacts/production-v1/`. Binding metadata records limited ZIP-to-dist byte comparison separately from the blocked official archive verifier. Hashes identify these bytes; they do not prove runtime behavior, human consent or release acceptance. Source has uncommitted changes; no clean-commit human approval is possible for this snapshot. Build environment is Node 24.21.0 with lockfile-installed dependencies and skipped lifecycle installation scripts.

For controlled parent inspection on supported Linux Chromium: verify checksums, extract candidate ZIP into a new local directory, open `chrome://extensions`, enable Developer mode, and Load unpacked from that extracted directory. Keep its `manifest.json`, `worker.js`, `content.js`, `popup/` and `assets/` together. Inspect only synthetic checkout data. Site detection remains explicit opt-in; records remain local. Deleting a subscription does not cancel billing. Installation is not an acceptance pass and no user QA execution is requested.

## Remaining acceptance

Parent must review this diff and independently run the exact automated commands in production-v1-handoff.md with native subprocess, display, loopback and registry access. Required controlled positive checkout, CRUD/persistence and revoke/quota/error runtime tests are present but not freshly passed here. Genuine human acceptance and exact-commit/manifest/ZIP attestation remain missing, with human QA stopped. Do not waive, fabricate or repurpose synthetic evidence to satisfy them. Final-tag/publication proof is absent and publication is unauthorized. Goal remains open.
