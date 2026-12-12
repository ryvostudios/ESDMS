# ESDMS V2 independent audit

## Baseline

The checkout at `~/Projects/ESDMS` started clean on `feature/esdms-v2-platform`
at `cf299091a1baec7979617a12749e6c8cbf600589`, 40 commits ahead of the
reported base `03552e0`. This audit uses the local branch and synthetic
records. GitHub's public repository was visible on 2026-12-10. Render
deployment settings and GitHub write access still require separate verification.
[Public repository](https://github.com/ryvostudios/ESDMS)

| Check | Independent evidence |
|---|---|
| Database identity | PostgreSQL 17.11 test cluster at port 55432, database `eset_test`, data directory `~/.esdms-pg/test/data`. Development cluster at port 55433, data directory `~/.esdms-pg/dev/data`, database `esdms_dev` serving as non-superuser `esdms_runtime`. Both cluster processes matched their private directories. |
| Test guard | The original runner refused remote hosts and unsafe database names. Provided mode could validate the wrong URL. Two subprocess regressions cover the fix. |
| Health | Local HTTP liveness returned 200 `ok`. Readiness on the development database at level 60 returned 200 `ready`, including compatible schema and runtime provisioning. |
| Frontend baseline | `npm test` passed 481 of 481 tests in 77 files. `npm run build` passed with a main-chunk size warning. `npm run lint` failed on one redundant assignment in the push service worker. The fix passed lint and build. |
| Backend baseline | A fresh `npm test` run from a Git archive of `cf29909` passed 1,020 of 1,020 tests in 469.61 seconds on an isolated SCRAM cluster at port 55435. In the initial run, four tests failed after migration and readiness changes entered the active checkout. The immutable snapshot is the baseline. |
| Dependency audit | `npm audit --json` returned 10 backend package findings (2 high, 8 moderate) and 4 frontend findings (all moderate). The backend highs are the same unzipper advisory and its ExcelJS dependency path. |
| History review | `gitleaks git --redact=100 --log-opts=--all` scanned local Git history and flagged four synthetic password fixtures in test sources. No credential values were recorded in this register. |

## Requirements completion register

[REQUIREMENTS_COMPLETION.md](REQUIREMENTS_COMPLETION.md) contains current
classifications, incomplete acceptance, affected sources, dependencies, security
implications and remediation. [TRACEABILITY.md](TRACEABILITY.md) preserves the
original requirement IDs. [RELEASE_READINESS.md](RELEASE_READINESS.md) separates
local verification from external/device/native and production release gates.

The initial local gaps (CMS, evidence, procurement reports, P-24, expanded recovery,
module guide and release documentation) have implementations and independent
evidence in this register's follow-up sections. Latest full regression passed
1,044/1,044 backend and 488/488 frontend; lint/build passed. Final Chrome shared-device UI logout/login, explicit DENY and threshold controls
passed. Local Phase 9 acceptance is complete; production release gates remain
open. CURRENT_STATUS.md and RELEASE_READINESS.md state the exact boundaries.

## Findings register

| ID and severity | Evidence, impact and remediation | Verification and residual risk |
|---|---|---|
| ESDMS-9-01 High (developer tooling) | `run-tests-with-disposable-db.js` could check `TEST_DATABASE_ADMIN_URL` while the role-changing suite ran against a different `DATABASE_URL` in provided mode. It now checks and passes the same URL and refuses URL routing parameters. | Two tests in `disposable-db-guard.test.js` pass. Dedicated SCRAM cluster identity must still be verified before running validation. |
| ESDMS-9-02 High (recovery integrity) | A full package missing required objects could have a run verification timestamp for a successfully copied encrypted package. Overview and retention then counted it as a recovery point. Run-level verification, retention and restore-test recording now require complete data. | `backup.test.js` covers the missing object, re-verification, the historical timestamp case and protection of an earlier recovery point. Provider and retention concurrency review remains open. |
| ESDMS-9-03 Medium (backup availability) | `scheduler-tick.js --http` eagerly loaded database and app configuration. A valid HTTP response also exited successfully when the enclosed scheduled job failed. The signing path now runs with just a token and validates the response. | `scheduler-cli.test.js` covers real local HTTP signing and failure propagation. X-04 still requires observed production scheduling and completion. |
| ESDMS-9-04 High dependency advisory, remediated | Unzipper GHSA-2756-j7rr-9464 is installed through ExcelJS. Employee and opening entitlement imports call bounded `workbook.xlsx.load`, using the in-memory parser. Existing direct source and runtime guard tests cover the absence of calls to the extraction path in the app. | Independently observed source paths and baseline finding. Preserve the bound and regression. Scoped unzipper 0.12.5 override passed compatibility and complete regression. [Advisory](https://github.com/advisories/GHSA-2756-j7rr-9464) |
| ESDMS-9-05 Moderate advisories (reachability under review) | Glob and minimatch are pulled by archive and development tooling. Application archive creation appends server-generated named entries. Frontend workbox uses repository build configuration rather than user-submitted patterns. | Paths/reachability and major-version compatibility reviewed; residual moderate findings remain in PHASE9_SECURITY. The audit-suggested major downgrades were not applied. |

These initial findings are superseded by the full status/source index in
PHASE9_SECURITY.md. Production readiness remains blocked by external gates.

## Follow-up source findings — 2026-12-11

| ID / severity | Evidence and remediation | Regression / residual |
|---|---|---|
| ESDMS-9-06 High, confidentiality | Previous purchase price lookup applied site scope but omitted department scope for an ordinary commercial actor. Resolved scope now constrains the recorded historical query. | `ipo-purchasing.test.js` verifies other department refused, own department allowed, explicit site scope allowed. Focused suite passed. |
| ESDMS-9-07 Medium, infrastructure privilege | Backup provisioning used cluster reader membership. Replaced by explicit current-database public-schema SELECT grants, membership rejection and password preservation. | `backup.test.js` proves no unrelated schema read or business write. Role must be reprovisioned after new tables. |
| ESDMS-9-08 High, restore isolation | PostgreSQL URL parameters could redirect a checked restore target. Restore now refuses query/fragment/protocol overrides. Incomplete full packages refused before restore. | Focused negative regressions passed. Dedicated cluster identity still requires operator verification. |
| ESDMS-9-09 Medium, restored browser sessions | Restore previously relied on operator key rotation for session isolation and retained push subscriptions. Automatic session-version increment and push revocation now accompany outbox/cloud/scheduler neutralization. | Focused restore regression and isolated CLI restore passed. Expanded restored HTTP authorization passed; see PHASE9_RECOVERY.md. |

Browser sweep independently completed 125 route/role observations and 30
responsive observations without page exceptions or document overflow. Corrected
new-demand→edit component reuse crash and 320px dashboard overflow. Latest
frontend 484/484, lint and build pass. Full backend latest 1,030/1,032, with
two fixture corrections pending verification and a clean full rerun.

## Newly reconciled policy configuration gap

Phase 9 §47 requires graphical approaching-eligibility threshold configuration.
At the pre-P-24 checkpoint, `workforce-insights/overview.service.js` used fixed `0.25` and
`WorkforceOverviewPage.jsx` describes the last quarter. P-24 was open at that checkpoint.
The later P-24 remediation below supersedes this historical missing classification.
Remediation: bounded, versioned HR-authorized configuration with audited change,
safe display semantics and overview regression. No official percentage may be
claimed until company confirmation. Existing threshold is historical behavior.

## Final regression result for this checkpoint

The unchanged-code rerun after the fixture corrections passed 1,032/1,032
backend tests, zero skipped or cancelled, in 461.74 seconds. Frontend remains
484/484 with successful lint/build. This closes the regression failures from
the preceding run but does not close the remaining Phase 9 acceptance gaps.

## P-24 remediation checkpoint

The hardcoded threshold is replaced by constrained per-policy configuration
(1–100% eligible cycle remaining, historical default 25). HR policy management,
optimistic revision, actor/time before/after audit history and common rotation
read-model classification are implemented. Dashboard and balance export use the
same setting. Targeted backend 31/31; frontend 485/485, lint/build; Chrome
default/draft/history interactions at 390/1440 passed. Migration 66→67 passed
on the identified isolated source. Full backend rerun after all remaining
changes is still required. No company policy was activated.

## Latest remediation and recovery checkpoint

- Expanded restore: 113 tables, 936 rows, 5/5 files, 0.285 s generation,
  1.15 s restore. 23 representative table fingerprints and frozen source state
  matched; 56 restored API checks and 7 authorized download checksums passed.
  See [PHASE9_RECOVERY.md](PHASE9_RECOVERY.md).
- Five current PDF types raster-inspected across all pages, with decoded
  synthetic QR. See [PHASE9_PDF_REVIEW.md](PHASE9_PDF_REVIEW.md).
- Export slot cleanup corrected; targeted report/PDF checkpoint 32/32 passed.
- MFA enrollment race, missing enrollment reauthentication and protected-role
  recovery promotion gap corrected. Privileged security/follow-up 12/12 passed.
- Malformed dates in Rotation/Insights now return validation failure without
  throwing RangeError. Targeted remediation suites 56/56 passed.
- ExcelJS's unzipper overridden to maintained 0.12.5 after advisory and registry
  review. Exported Parse/Open interfaces verified, bounded XLSX imports and
  report generation passed. No forced downgrade was applied. Backend audit now
  has zero high/critical and eight moderate package findings; frontend has four
  moderate findings. Final dependency/regression review remains in progress.
- Memory diagnostic 3/3 passed. Single combined export post-GC heap returned to
  baseline; three concurrent exports reached 633 MB RSS. See benchmark report.


## Resumed checkpoint: bulk attendance and recovery classification

The expanded recovery acceptance is complete locally: PHASE9_RECOVERY.md records
113 tables/936 rows/5 files, 23 matching fingerprints, 56 API checks and 7
matching authorized downloads. PHASE9_PDF_REVIEW.md records every page of five
supported PDF types and synthetic QR decoding. Initial P-24 and PDF gaps above
are historical and superseded by these implementations/evidence.

Additional independent defects fixed: exact PostgreSQL microsecond event cursors
prevent full-page accrual looping; large attendance screens use acknowledged
1,000-entry batches with partial-failure retry; incomplete legacy backup timestamps
no longer suppress overdue reminders/Action Center. The metadata-only backup
activity provider fulfills the original administrative report requirement, bringing
registration from 108 to 109 without removing any of the original 105 providers.

Current security findings, ownership/lifecycle and concurrency matrices are in
PHASE9_SECURITY.md, COMPONENT_AUDIT.md and CONCURRENCY_VERIFICATION.md. Final
regression status is tracked in CURRENT_STATUS.md, never inferred from earlier
counts. External prerequisites remain open and no remote write was performed.


## Final independent local acceptance

Backend 1,044/1,044 and frontend 488/488 passed; lint/build passed. Correctly
configured final Chrome sweep passed 125 route/role and 30 responsive observations
at five widths with zero exceptions, overflow or throttling. Threshold controls
at 390/1440, explicit DENY and same-page CEO logout→employee UI login passed;
retained CEO cookie was refused and API cache entry count was zero. The first
misconfigured QA build and selector timeouts were diagnostic failures, not passes.

All identified locally actionable high/medium/low findings are remediated with
regression coverage. Remaining moderate transitive advisories and external/native
verification are explicit. 109 reports, schema 67, 20 implemented components.
Supported local Phase 9 is complete. No production-readiness or deployment claim
is made. See RELEASE_READINESS.md and REQUIREMENTS_COMPLETION.md for open gates.
