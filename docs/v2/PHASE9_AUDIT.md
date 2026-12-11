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

[TRACEABILITY.md](TRACEABILITY.md) retains the original requirement IDs and prior
evidence. The rows here record independent status and gaps. A passing targeted
test establishes the specific behavior it asserts. Full acceptance stays open
where workflow, device, documentation, or field verification is pending.

| Requirement | Independent classification and current behavior | Remaining evidence or acceptance |
|---|---|---|
| R3.1–R3.8 and Phase 9D | Implemented, partially verified. Trusted manifests, route gates, runtime module states and reports are present in `shared/modules`. | Complete the per-module dependency and lifecycle matrix, including restoration of pending work, existing sessions, and cross-module write ownership. |
| R4.1–R4.12 and Phase 9A | Partially verified. Repository, database isolation, health, full baseline suites, audit tools and guard regression results are above. | Record final backend results. Complete source reconciliation and the deployment visibility review. |
| R5.1–R5.6 | Implemented, partially verified. Install affordances, platform guidance, shell precache and a separate push handler are present. | Check native install where available, cross-user logout, authenticated-response cache behavior, and active draft update deferral. |
| R5.7, R13.2 and T-02 | Externally blocked for physical-device validation. | Run representative physical iPhone, Android and Safari checks. Local browser testing remains actionable. |
| R6.1–R6.4 and R6.6 | Implemented, partially verified. Administration areas, module plans, roles, step-up, MFA and runtime status are wired through protected backend endpoints. | Reconcile privileged workflows and data ceilings in the source security review, including CEO and IT authority and explicit DENY. |
| R6.2, R6.2a, X-05 and P-16 | Implemented, externally blocked for verified account-owner recovery delivery and the approved mandatory MFA rollout. | Retain recovery control evidence and confirm verified owner delivery, enrollment and custody before operator rollout. |
| R6.5, Phase 9B §10 | Implemented, partially verified. Controlled palette editing and contrast validation are present. | Preview, defaults and history implemented and targeted tests passed. The inspected source has light content and dark navigation chrome, with no preexisting global dark-mode switch. |
| R6.5b, Phase 9B §11 | Implemented, partially verified. Navigation settings use the existing CMS, validated path allowlist, step-up, optimistic revisions and audited changes. | Verify both navigation surfaces in a live browser and verify upgrade from level 60. |
| R6.5c, Phase 9B §12 | Implemented, partially verified. Approved structured in-app wording and append-only versions are present. | Version and validate structured in-app message fields. Preserve recipient scope, fixed lock-screen content and mandatory security content. Verify approved variables and synthetic preview. |
| R6.5d, Phase 9B §13 | Partially implemented. Existing document branding handles public issuer details and validated logos. | Inventory issuance paths, add controlled document-type layouts and text, preserve historical issued bytes and visually inspect synthetic PDFs. |
| R6.5e, Phase 9B §14 | Implemented, partially verified. Drafts, publication, archival, audience and module filtering, search and history are present. | Add scoped help articles, drafts, publication, history, archival and search. Render plain or safely structured text and gate module-specific content. |
| R7.1–R7.7 and R8.12 | Implemented, partially verified. Existing attendance correction notes remain available. Phase 9 adds protected JPEG and PNG evidence. | Verify the latest attendance, runtime and recovery regression checks and live browser preview. Retain removed evidence privately for recovery and audit. |
| R8.1–R8.11 | Implemented, partially verified. Versioned policies, rotation events, leave ledger and conversation are present. | Reconcile policy options and concurrency rules. P-01–P-06 and related employment decisions require company direction. |
| R9.1–R9.9 and T-01 | Implemented, partially verified. Workforce dashboards and the synthetic benchmark harness exist. | Re-measure on synthetic 100, 500 and 2,000 employee datasets and verify actual browser flows. |
| R10.1–R10.6 and T-03 | Implemented, partially verified. In-app, Action Center and signed jobs are implemented. Existing provider results are synthetic. | Browser delivery requires a real permission grant. Device testing and live provider status remain open. |
| R10.7 and R13.1/R13.3/R13.4 | Deferred to separately planned future modules. | Company Mail, Outlook Calendar and Company Files require their own authorization and design. Verified system recovery notices are a separate production gate. |
| R11.1–R11.8 and R14.1–R14.3 | Phase 9 procurement providers independently tested with recorded estimates, purchase events and carry-forward claims. The center retains its existing provider registration and confidentiality model. | Complete native Excel inspection and report-wide scope and archive review. |
| R12.1–R12.6 and R14.4 | Implemented, partially verified locally. Backup recovery-point classification and signed trigger defects corrected. | Expanded isolated restore, concurrency and provider failure checks. X-03, X-04, X-08, T-06 and X-07 remain approval or configuration gates for production. |
| Master §14–§16 and Phase 9E–9I | Partially verified. Source review and regression evidence are in progress. | Complete the security register, performance and concurrency matrix, full frontend inventory, browser checks, recovery drill and native Excel review. |
| Master §18–§20 and Phase 9J | Awaiting infrastructure approval for production. Local release and handover documentation is in progress. | Keep X-07 open and produce the release checklist, rollback decision tree, readiness matrix and draft PR. |

## Findings register

| ID and severity | Evidence, impact and remediation | Verification and residual risk |
|---|---|---|
| ESDMS-9-01 High (developer tooling) | `run-tests-with-disposable-db.js` could check `TEST_DATABASE_ADMIN_URL` while the role-changing suite ran against a different `DATABASE_URL` in provided mode. It now checks and passes the same URL and refuses URL routing parameters. | Two tests in `disposable-db-guard.test.js` pass. Dedicated SCRAM cluster identity must still be verified before running validation. |
| ESDMS-9-02 High (recovery integrity) | A full package missing required objects could have a run verification timestamp for a successfully copied encrypted package. Overview and retention then counted it as a recovery point. Run-level verification, retention and restore-test recording now require complete data. | `backup.test.js` covers the missing object, re-verification, the historical timestamp case and protection of an earlier recovery point. Provider and retention concurrency review remains open. |
| ESDMS-9-03 Medium (backup availability) | `scheduler-tick.js --http` eagerly loaded database and app configuration. A valid HTTP response also exited successfully when the enclosed scheduled job failed. The signing path now runs with just a token and validates the response. | `scheduler-cli.test.js` covers real local HTTP signing and failure propagation. X-04 still requires observed production scheduling and completion. |
| ESDMS-9-04 High advisory (app reachability under review) | Unzipper GHSA-2756-j7rr-9464 is installed through ExcelJS. Employee and opening entitlement imports call bounded `workbook.xlsx.load`, using the in-memory parser. Existing direct source and runtime guard tests cover the absence of calls to the extraction path in the app. | Independently observed source paths and baseline finding. Preserve the bound and regression, review upstream upgrade compatibility. [Advisory](https://github.com/advisories/GHSA-2756-j7rr-9464) |
| ESDMS-9-05 Moderate advisories (reachability under review) | Glob and minimatch are pulled by archive and development tooling. Application archive creation appends server-generated named entries. Frontend workbox uses repository build configuration rather than user-submitted patterns. | Full dependency paths and fixed-version compatibility still need review. The audit-suggested major downgrades were not applied. |

The audit is in progress. Local Phase 9 completion and production readiness are
both open.

## Follow-up source findings — 2026-12-11

| ID / severity | Evidence and remediation | Regression / residual |
|---|---|---|
| ESDMS-9-06 High, confidentiality | Previous purchase price lookup applied site scope but omitted department scope for an ordinary commercial actor. Resolved scope now constrains the recorded historical query. | `ipo-purchasing.test.js` verifies other department refused, own department allowed, explicit site scope allowed. Focused suite passed. |
| ESDMS-9-07 Medium, infrastructure privilege | Backup provisioning used cluster reader membership. Replaced by explicit current-database public-schema SELECT grants, membership rejection and password preservation. | `backup.test.js` proves no unrelated schema read or business write. Role must be reprovisioned after new tables. |
| ESDMS-9-08 High, restore isolation | PostgreSQL URL parameters could redirect a checked restore target. Restore now refuses query/fragment/protocol overrides. Incomplete full packages refused before restore. | Focused negative regressions passed. Dedicated cluster identity still requires operator verification. |
| ESDMS-9-09 Medium, restored browser sessions | Restore previously relied on operator key rotation for session isolation and retained push subscriptions. Automatic session-version increment and push revocation now accompany outbox/cloud/scheduler neutralization. | Focused restore regression and isolated CLI restore passed. Expanded restored HTTP authorization remains open. |

Browser sweep independently completed 125 route/role observations and 30
responsive observations without page exceptions or document overflow. Corrected
new-demand→edit component reuse crash and 320px dashboard overflow. Latest
frontend 484/484, lint and build pass. Full backend latest 1,030/1,032, with
two fixture corrections pending verification and a clean full rerun.

## Newly reconciled policy configuration gap

Phase 9 §47 requires graphical approaching-eligibility threshold configuration.
`workforce-insights/overview.service.js` currently uses fixed `0.25` and
`WorkforceOverviewPage.jsx` describes the last quarter. P-24 remains open.
Classification: partially implemented, locally actionable configuration missing.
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
