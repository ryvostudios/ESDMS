# Phase 9 independent acceptance review

Reviewer: Claude (Claude Code), 2026-12-12. Scope: Codex's Phase 9 work,
`cf29909..11535c7` on `feature/esdms-v2-platform` (30 commits, 178 paths).
Codex's reports were treated as claims to check, not as evidence.

## Decision

**Accepted after documented corrections** for local completion.
**Production readiness: not ready**; it stays blocked by the external gates
below. Phase 10 was not started.

## How the review was done

- **Risk-ranked source review** of the diff. Read in full: authentication
  and recovery (`security.service.js`, `security.routes.js`), scheduler
  signing and CLI, backup generation, restore, worker, retention, the
  recovery-point predicate, both provisioning scripts, the restore CLI,
  attendance evidence (service, upload, routes, migration), procurement
  previous-price scope and the pricing/carry-forward reports, CMS theme,
  navigation, help, notification templates, official document templates and
  branding, structured settings, rotation threshold, accrual cursor, the
  test runner guard, and the dependency override.
- **Checked by targeted reading:** the remaining routes, migrations
  1787450000000–1787456000000, the audit-scope trigger history, frontend
  navigation filtering and the download paths. Styles and the remaining
  frontend editor markup were skimmed only (the backend enforces their
  rules).
- **Independently executed:** full backend and frontend suites, frontend
  lint and build, a syntax check of all 435 backend source, script and
  migration files (the backend has no ESLint configuration), npm audits,
  module/report/migration counts, a read-only check of Codex's restored
  drill database (port 55436), the memory diagnostic at export limits 3
  and 1, and an idle API memory measurement.

## Verified claims

| Claim | Result |
|---|---|
| 109 reports; 20 implemented, 4 planned components (5 core); migration level 67 | Confirmed from code |
| 15 remediated findings (7 high, 7 medium, 1 low) | All 14 code fixes read and judged correct (9-01 … 9-16; 9-05 is the residual group). No regression of existing protections found |
| 12 moderate dependency findings (8 backend, 4 frontend), none high/critical | Confirmed by `npm audit`. Not reachable from user input: the app never calls `archive.glob()`/`directory()`, and the frontend paths are build-time `workbox-build` |
| Restored drill: 113 tables, level 67, no live side effects | Confirmed read-only on `esdms_restore_phase9_final_1796984402218`: 0 enabled schedules, 0 live push subscriptions, 0 stored cloud credentials, 0 pending outbox rows, 1 evidence row |
| Issued PDFs immutable | Stored bytes are served for issued Gate Pass, IPO and Delivery Challan documents; templates affect only new renders |
| Nothing activated | No change to `render.yaml`, env files or CI; no production keys, accounts, schedules or mandatory MFA |
| Backend 1,044/1,044 | **Not reproduced on the first run:** 1,043/1,044 (see A-4). The final run after corrections is in "Results" |

## Findings

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| A-1 | Medium (availability of backups) | 9-07 replaced the backup role's cluster-wide reader with per-table `SELECT` granted at operator provisioning time. Tables added by later migrations (Phase 9 itself added several) are unreadable to `esdms_backup` until the operator re-runs the script, and nothing in `db:release` or the release plan says so. The first backup after such a release fails (closed, with an alert) | **Fixed.** `provision-db-roles.sql` (run by `db:release` as owner) now grants `SELECT` per table and sequence to `esdms_backup` **only if the operator already created it**. It never creates or alters the role. Regression: `db-privilege-boundary.test.js` (new table becomes readable, no write, no sequence use, no CREATE, attributes unchanged); the static test now pins the single dynamic grant |
| A-2 | Medium (resource exhaustion) | The three-export admission limit covered only the Report Center. The module export endpoints (attendance, leave, rotation, insights, workforce, procurement, bulk document ZIP) built workbooks with no bound, so concurrent authenticated requests could exceed any memory budget | **Fixed.** One shared slot (`acquireExportSlot`, `exportSlot` middleware) now bounds every API export to one per user and `REPORT_EXPORT_CONCURRENCY` per process (1–3, default 3, unchanged behaviour). Regression: `report-center.test.js` (release after response, per-user and process-wide refusal across both paths) |
| A-3 | Low (UX) | Public `recovery/status` reports a token as valid for a protected (CEO/IT) account without MFA, which `recovery/complete` then refuses (9-12). Safe, but confusing | Not changed; recorded |
| A-4 | Low (pre-existing robustness) | First full run: one 500 in `module-lifecycle.test.js` when Gate Pass detail loading waited the full 5 s pool connection timeout right after a successful create. It happened while the reviewer ran about 435 syntax-check processes, audits and a frontend build at the same time; it passed 3/3 in isolation and in the final run. Under real load the same pattern would return 500 after a committed create, so a user might retry and create a duplicate draft | Not changed (pre-existing, environmental); recorded |
| A-5 | Info | The Material Demand List PDF is re-rendered on each download and was never stored, so it follows template changes. IPO and Delivery Challan only re-render when no stored copy exists. Predates Phase 9 | Recorded |

No critical or high finding was identified in Codex's changes.

## Memory and hosting (2,000 employees, local arm64)

| Measurement | Result |
|---|---|
| Idle API process (`node src/server.js`) | 180 MB RSS |
| Test harness baseline (fixtures in the same process) | ~405 MB RSS |
| One combined five-report export | peak +55–60 MB RSS over the harness baseline, heap peak ~180 MB |
| Four users, limit 3 | 3 × 200, 1 × 429; peak 728 MB RSS, heap 452 MB |
| Four users, limit 1 | 1 × 200, 3 × 429 (immediately); peak 465 MB RSS, heap 175 MB |

Command: `REPORT_EXPORT_CONCURRENCY=<n> NODE_OPTIONS=--expose-gc PERF_MEMORY=1
PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js`.

- **One export alone adds about 60 MB RSS; three together add about 100 MB
  each.** No retention was seen:
  memory returned towards baseline after idle collection.
- **Headroom estimate (not a production measurement):** an API at the
  default limit of 3 can reach about 500 MB from exports alone on top of its
  180 MB baseline, so 512 MB is not supported; budget 1 GiB. With
  `REPORT_EXPORT_CONCURRENCY=1` the estimate is about 240–310 MB, which may
  fit 512 MB, but only an observed production-like load test can confirm it.
- **The backup worker** must run in its own process with its own budget
  (Codex measured a 40 MiB package at 339 MB RSS, excluding `pg_dump`).
- **Not done:** streaming workbook generation (ExcelJS streaming writer)
  would cut peaks further but is a larger change to stable report code.
- **Scheduler evaluation:** agrees with Codex and Phase 8. A Render cron job
  (paid, needs approval) or a company machine; GitHub Actions only for the
  signed tick, never for backups. Nothing was purchased or created.

## Results

| Check | Result |
|---|---|
| Backend, first independent run (Codex's code) | 1,043/1,044 (A-4) |
| Backend, final run after corrections | 1,046/1,046 (409 s; zero failed, cancelled or skipped) |
| Targeted suites after corrections | `db-privilege-boundary` 12/12; `report-center` 15/15; ten export-using suites 88/88; `module-lifecycle` 14/14 ×3 |
| Frontend | 488/488 (81 files) |
| Frontend lint / production build | Clean / built (27 precache entries) |
| npm audit | Backend 8 moderate, frontend 4 moderate; 0 high/critical |

## Remaining risks

- Production sizing is extrapolated, not measured on production hardware.
- Exports still build whole workbooks in memory (bounded, not streamed).
- No live cloud, scheduler, push, device or native Excel verification
  (X-03, X-04, T-02, T-03, T-05).
- Pool-timeout 500 after a committed write (A-4) is a general pattern.

## External release gates (unchanged)

X-07 (Render settings; blocks push/PR/deploy), X-02 (public repository),
X-03 (company cloud accounts), X-04 (scheduler and worker resources), X-05
(verified recovery notice channel), X-08 (recovery-key custodians), P-16
(mandatory privileged MFA rollout), T-02/T-03/T-05/T-06 and company policy
sign-off.
