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
| A-3 | Low (UX) | Public `recovery/status` reports a token as valid for a protected (CEO/IT) account without MFA, which `recovery/complete` then refuses (9-12). Safe, but confusing | **Resolved in Phase 9.1** (below) |
| A-4 | Low → resolved | First full run: a Gate Pass create committed, then its detail read waited the full 5 s pool timeout and returned 500, so a user retry could create a duplicate draft | **Resolved in Phase 9.1** (below) |
| A-5 | Info | The Material Demand List PDF is re-rendered on each download | **Clarified in Phase 9.1**: a working list by design, not an issued document (below) |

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


## Phase 9.1 stabilization (2026-12-12)

### A-4: ambiguous successful writes

- **Root cause.**
  - `getGatePassDetail` fanned four reads out with `Promise.all`, so one
    request held up to four pool connections.
  - Under load the detail read after a committed create could wait out the
    5 s pool timeout and return 500 for a draft that existed.
  - `getDemandDetail` had already been fixed this way; the Gate Pass path
    had not.
- **Fixes.**
  1. **Gate Pass detail** reads now run on one checked-out connection, like
     Demand detail.
  2. **Idempotency keys** (migration `1787457000000_create-idempotency`,
     level 68): Gate Pass and Material Demand creates accept an
     `Idempotency-Key` UUID header.
     - The key is stored on the created row with a unique index per
       creating user.
     - A retry returns the existing record (200).
     - Concurrent identical requests serialize on the index and resolve to
       one row.
     - Another user's key never finds someone else's record.
     - Requests without the header behave as before.
  3. **Frontend:** both create pages keep one key per submission across
     retries and drop it after success (`newRequestKey()` in the API
     client).
- **Other create endpoints inspected.**
  - Employee create has the same post-commit read, but its required, unique
    employee code turns a retry into a conflict, never a duplicate.
  - Leave submission returns from inside its transaction, with
    notifications in the outbox.
  - Fleet, delivery challan, contract, user (unique email), catalog and
    configuration creates return their insert result without a second read.
  - No other confirmed instance.
- **Tests (`create-idempotency.test.js`, 6):**
  - successful creation;
  - identical retry;
  - four concurrent identical requests;
  - an injected failure right after the commit, then a retry;
  - a lost response (aborted client), then a retry;
  - distinct submissions with and without keys;
  - an invalid key;
  - another user reusing a key;
  - and the same set for Material Demand.
  - Frontend: a retry after an error reuses the key (`DemandFormPage.test.jsx`).

### A-3: recovery status

- **Change:** `recovery/status` now answers `{ valid: false,
  operatorRequired: true }` when a valid token belongs to an account that
  became CEO or IT Manager and still has no two-step verification.
- **Recovery page:** shows "This recovery can't be completed here. Ask your
  IT administrator to finish it using the documented recovery procedure",
  with no password form.
- **Enumeration safety:**
  - No role, MFA or email is revealed.
  - Unknown or expired tokens still get exactly `{ valid: false }`.
  - The flag is only reachable with a valid 256-bit token.
- **Unchanged:** the rate limits, completion's refusal, and token state
  (checking status uses nothing up).
- **Tests:** `privileged-security.test.js` and `security.test.jsx`.

### A-5: Material Demand List PDF

- **Finding:** it is a **dynamic working document, not an issued one**.
  It was never persisted, is regenerated from live demand data on each
  download, and carries no pricing.
- **Already recorded:** the decision has been in `docs/CMS.md` since
  branding was introduced.
- **No change to business semantics.** Issued Gate Pass, IPO and Delivery
  Challan PDFs keep their stored bytes.
- **Editor note:** the Official PDF templates editor now says so when the
  Demand List is selected (`DocumentTemplateEditor.test.jsx`).

### Isolated production-mode resource test

Full method, tables and caveats are in PHASE9_PERFORMANCE.md ("Phase 9.1").

- **Limit 3:** about 830 MB uncapped; 564 MB with a 384 MB heap cap.
- **Limit 1 with a 256 MB heap cap:** 414 MB, about 100 MB under 512 MiB.
- **Recommended:** a 1 GiB API with `REPORT_EXPORT_CONCURRENCY=3` and
  `NODE_OPTIONS=--max-old-space-size=384`.
- **512 MiB:** only with limit 1 and a 256 MB heap cap, after confirming on
  the platform. It is not claimed to be sufficient.
- **Backup worker:** a separate service with at least 512 MiB (measured peak
  273 MB) and temporary disk of at least 2× the package.

### Phase 9.1 results

| Check | Result |
|---|---|
| Backend full suite | 1,053/1,053 (415 s; zero failed, cancelled or skipped) |
| Frontend full suite | 491/491 (82 files) |
| Frontend lint / production build | Clean / built |
| Backend syntax check | 437/437 files |
| Targeted | `create-idempotency` 6/6, `privileged-security` 9/9, `DemandFormPage` 2/2, security UI 5/5, `DocumentTemplateEditor` 1/1 |
