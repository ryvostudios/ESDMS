# ESDMS V2 current status

Handover updated 2026-12-12; verification below was executed 2026-12-11. Branch `feature/esdms-v2-platform`, existing checkout
`~/Projects/ESDMS`. Original Claude/local commits, including `cf29909` and
`6f3a1ae`, are preserved. No push, PR, merge, deployment, production/staging change,
shared Homebrew cluster mutation or real cloud account connection occurred.

## GitHub push and CI remediation (2026-12-12)

- **X-07 resolved for the verified configuration.** Verified 2026-12-12 in the Render dashboard (read-only): `esdms-app-staging` is the only Render service connected to `ryvostudios/ESDMS`; it deploys branch `main`, with Auto-Deploy **off** and Pull Request Previews **off**. No Blueprint is linked to this repository, so no ESDMS preview environments exist. The two `permit-*` services and the only Blueprint belong to a separate repository. No ESDMS API service exists in Render yet.
- **Pushed.** `feature/esdms-v2-platform` was pushed to GitHub (commit
  `328b1f7`, as the authorized `ryvostudios` account). The push triggered no
  deployment. The repository remains **public**.
- **CI initially failed** for environment reasons: the frontend job had no
  `VITE_API_URL`; one backend test connected to `localhost:5432` directly
  (on developer machines, the shared Homebrew cluster); and a restore-guard
  test assumed the database wasn't on port 5432. See TESTING.md.
- **Not authorized yet:** production deployment, the PR and merge, and
  creating the ESDMS API service in Render.

## Phase 9.1 stabilization (2026-12-12)

- **A-4 resolved.** Gate Pass detail reads use one connection, and Gate Pass
  and Material Demand creates take a per-user `Idempotency-Key`, so a retry
  can't make a duplicate draft (migration level **68**).
- **A-3 resolved.** Recovery status tells a promoted, MFA-less protected
  account to use the operator procedure, without enumeration.
- **A-5 clarified.** The Demand List PDF is a working list by design, and
  the template editor now says so.
- **Production-mode resource test.** A separate production-mode API and
  backup worker were measured: 1 GiB is recommended; 512 MiB only with
  `REPORT_EXPORT_CONCURRENCY=1` and a 256 MB heap cap, after platform
  confirmation.
- **Results:** backend 1,053/1,053 (415 s; zero failed, cancelled or skipped), frontend 491/491, lint, build and syntax
  clean.
- **Details:** [PHASE9_ACCEPTANCE_REVIEW](PHASE9_ACCEPTANCE_REVIEW.md) and
  [PHASE9_PERFORMANCE](PHASE9_PERFORMANCE.md).

## Independent acceptance review (2026-12-12)

Claude reviewed Codex's Phase 9 (`cf29909..11535c7`): **accepted after
documented corrections** for local completion; **production readiness
remains blocked**. Two medium findings were fixed with regression tests:
the backup role now keeps read access to tables added by later releases
(A-1), and every API export now shares one admission bound with a
configurable limit, `REPORT_EXPORT_CONCURRENCY` (A-2). Final results:
backend 1,046/1,046 (409 s; zero failed, cancelled or skipped), frontend 488/488, lint and build clean. Details,
memory measurements and hosting guidance:
[PHASE9_ACCEPTANCE_REVIEW](PHASE9_ACCEPTANCE_REVIEW.md).

## Final local classification

**Supported, locally actionable Phase 9 is complete and independently verified.**
**Production release readiness remains blocked.** No Phase 10 work was started.

Read [RELEASE_READINESS](RELEASE_READINESS.md) for separate acceptance dimensions,
[REQUIREMENTS_COMPLETION](REQUIREMENTS_COMPLETION.md) for original requirement
reconciliation and gaps, and [PHASE9_FINAL_REPORT](PHASE9_FINAL_REPORT.md) for the
consolidated report. MASTER_SPEC remains unchanged. Historical checkpoint results
in the audit are not substituted for the final evidence below.

## Implemented and corrected

- Existing IT Center extended with controlled palette/contrast, navigation,
  structured notification wording, versioned Help and five supported official
  PDF template types. Backend permission/module gates remain authoritative.
- Private attendance correction evidence and three actual-data procurement
  reports completed; original 105 reports preserved. Metadata-only backup
  activity adds the 109th report under existing backup audit/view authority.
- P-24 uses existing HR rotation policies: integer 1–100% eligible cycle
  remaining, historical default 25%, optimistic revisions and before/after audit
  history; shared dashboard/balance-report classification. Schema level 67.
- Security fixes cover safe test target identity, complete recovery points,
  scheduler result handling, historical-price department scope, backup role
  privileges, restore routing/sessions/push, export slot cleanup, atomic MFA,
  enrollment step-up, protected-role recovery revalidation and malformed dates.
  ExcelJS unzipper is overridden to patched 0.12.5.
- Measured bulk defects fixed: exact PostgreSQL microsecond feed cursors prevent
  rotation loops; attendance sheets save acknowledged 1,000-entry batches and
  retain remaining edits after partial failures. Demand route reuse and narrow
  dashboard/PDF layout defects were corrected earlier in Phase 9.
- Permanent module, security, concurrency, performance, recovery, company policy,
  key custody, release/rollback, environment and operator/developer guides exist.

## Final verification

| Check | Independently executed result |
|---|---|
| Backend complete regression | 1,044/1,044; zero failures/skips/cancellations; 451.86 s |
| Frontend complete regression | 488/488, 81 files |
| Frontend lint / production build | Passed / passed; existing bundle-size warning |
| Dependency audits | Backend 8 moderate, frontend 4 moderate; zero high/critical |
| Module registry | 20 implemented + 4 planned; 5 protected |
| Reports | 109; all-provider authorization/output regression passed |
| Chrome full inventory | 125 route/role + 30 responsive observations; zero page exceptions, overflow or throttling |
| Widths | 320, 390, 768, 1280, 1440px |
| Final controls | HR threshold validation/default/history/keyboard at 390/1440, explicit DENY and actual UI cross-user logout/sign-in passed |
| PWA cache | Zero authenticated API entries |
| Official PDFs | Five types, all 11 pages raster-inspected, synthetic QR decoded; immutable issuance regression passed |
| Expanded isolated recovery | 113 tables, 936 rows, five files; 23 table fingerprints; 56 API + seven HTTP download checksums passed, including latest-code rerun |
| Recovery timing | Generation 0.285 s; restoration/provisioning 1.15 s; 1,129,073 encrypted bytes |
| Performance | 100/500/2,000 employee datasets; 2,000 confirmed rotation enrollments reconciled in 5.577 s, retry 2.763 s with zero new lots |
| Memory diagnostic | Three concurrent exports reached 633 MB RSS; heap returned near baseline; measured workload does not support 512 MB |
| Larger backup diagnostic | 40 MiB objects, about 0.49 s, peak Node RSS around 350 MB; pg_dump child excluded |
| Database compatibility | Clean 67 migrations, source 60→66→67 upgrade, current restored runtime/readiness passed |

The first misconfigured final browser artifact was rejected, rebuilt with the
isolated QA API origin and rerun. Earlier stale schema-fixture failure was fixed
and superseded by the complete passing run. Interrupted accrual benchmark exposed
the cursor defect and was not counted as a pass. Details are in TESTING.md.

## Git checkpoints and reproducibility

Latest production source checkpoints: `a62786a` P-24, `4e59a08` security,
`445edb8` export/date fixes, `4a5085c` patched unzipper, `8e23221` exact cursor,
`b821e47` batched drafts, `e0eaf01` backup predicate/report. Verification fixture
checkpoint `4daea30`; final enrolled benchmark `975126c`. Final documentation
commits follow these; run `git log -5 --oneline` for the current exact HEAD.
Small local checkpoints preserve the entire earlier commit sequence.

Commands, failed diagnostic explanations and final results are in TESTING.md.
Review artifacts: `~/ESDMS-review/T-09-phase9.UyeS880B/`; native Excel examples
and exact manual checklist are in EXTERNAL_VERIFICATION.md. Private environments
and harnesses: `~/.esdms-pg/phase9.jipMOr5e/`; never print credentials, keys or
cookies. Source PG 55435 data directory is inside that root; restore PG 55436
uses `~/.esdms-pg/phase9-restore.RcjAwxVj/data`. Final restore DB is
`esdms_restore_phase9_final_1796984402218`. Verify identity before any future use.

QA app is available at `http://127.0.0.1:55439` with the latest isolated build and
no job timers. It is this task's `qa-server.mjs`, not an ordinary user application.
No test or benchmark remains running at completion. Other applications and open
Excel workbooks were left untouched. Do not run backend suites concurrently or
modify migrations during a full suite.

## Remaining external gates and exact next action

X-07 is resolved for the verified Render configuration (see above). X-08 actual custodians/production keys,
X-04 approved scheduler/worker and observed completion, X-03 authorized live cloud
providers, T-03 actual Web Push/device delivery, T-05 native Excel, T-06 production
archive scope, verified owner recovery delivery, approved privileged MFA rollout,
official company policies, actual iPhone/Android/Safari, privacy approval and final
release authorization remain open. Moderate transitive advisories and unmeasured
production capacity remain documented residual risks. No real production
configuration or deployment was verified by this audit.

Next recommended action: with green CI on the pushed branch, open a draft PR
(separate authorization), then review RELEASE_READINESS.md and the owner checklist
in EXTERNAL_VERIFICATION.md. Obtain separate authorization before any further
remote write or production action.
Use RELEASE_PLAN.md only after applicable gates close. Do not automatically push,
create a PR, merge, deploy, enable schedules/MFA or begin Company Mail.
