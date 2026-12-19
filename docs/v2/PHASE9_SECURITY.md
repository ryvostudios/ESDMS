# Independent security findings and verification

The earlier implementation reports are historical context. Findings below come
from source inspection and independently executed synthetic regressions.
This register supplements the original security document and PHASE9_AUDIT.
Source boundary review and complete backend regression are recorded below.
Production prerequisites remain open; no absolute absence of vulnerabilities is claimed.

| Finding | Severity | Evidence / impact | Fix and regression | Residual |
|---|---|---|---|---|
| 9-01 test target mismatch | High | Provided-mode runner could check a different URL from role-changing tests. | Same effective URL, host/name/URL-override and dedicated-cluster guards. `disposable-db-guard.test.js`. | Operator must verify cluster identity. |
| 9-02 incomplete recovery point | High | A copied partial package could gain verified status and displace valid retention points. | Completeness required for verification, retention, restore-test and restore. `backup.test.js`. | Live destination failure/recovery still gated. |
| 9-03 scheduler false success | Medium | HTTP trigger loaded DB config and accepted enclosed job failure as CLI success. | Lazy signing-only path and response validation. `scheduler-cli.test.js`. | Actual scheduler/worker still unconfigured. |
| 9-04 unzipper Zip Slip advisory | High dependency advisory | ExcelJS brought unzipper 0.10.14. The extraction path was unused, but dependency remained vulnerable. | Scoped override to unzipper 0.12.5; installed Parse/Open API inspected, in-memory XLSX imports and exports tested. | Complete backend 1,044/1,044 and frontend 488/488 passed after override. |
| 9-05 glob/minimatch advisories | Moderate | Development tools and archive file-glob helpers include vulnerable versions. | Reachability review and bounded trusted patterns; no forced major downgrade. | Backend eight and frontend four moderate package findings remain, see below. |
| 9-06 previous price scope | High | Site-only historical lookup could disclose another department's actual price. | Authoritative supply-chain department/site resolver applied to historical query. `ipo-purchasing.test.js`. | Future derived-price surfaces must reuse this interface. |
| 9-07 backup broad reader | Medium | Cluster reader membership exceeded intended application schema access. | Explicit current-database schema/table/sequence SELECT, membership rejection, existing passwords preserved. `backup.test.js`. | Reprovision after migrations add tables. |
| 9-08 restore routing override | High | PostgreSQL URL parameters could redirect an otherwise checked target. | Reject protocols/query/fragment overrides, require empty isolated named local target. `backup.test.js`. | Production restore is a separate authorized runbook. |
| 9-09 restored sessions/push | Medium | Old sessions relied on operator signing-key rotation; subscriptions survived. | Session-version increment, push revocation and existing external job/cloud neutralization. Expanded restored HTTP and checksum checks passed. | Never activate integrations in a restored test copy. |
| 9-10 export slot leak | Medium | `report_exports` initial INSERT happened outside cleanup try/finally. Transient DB failure could block future exports for that user. | Move insertion inside cleanup scope. Inject failure, then retry successfully in `report-center.test.js`. | Admission limit remains per process; no cluster-wide resource claim. |
| 9-11 concurrent MFA enrollment | High | Read-before-upsert allowed a pending setup to overwrite a just-enabled secret and clear recovery codes. | Conditional upsert only while `enabled_at IS NULL`; zero rows conflicts. Deterministic race regression in `privileged-security.test.js`. | Compromised owner password/session still requires incident recovery. |
| 9-12 recovery across IT promotion | High | Ordinary-account recovery token could complete after target became protected without MFA. | Lock current user before token, recheck current protected role and MFA at completion. Promotion regression refuses and leaves token unused. | Verified owner notification channel remains X-05. |
| 9-13 MFA enrollment reauthentication | Medium | A session could start/confirm MFA without recent password verification. | Step-up guards on enrollment/confirmation and password-change gate for authenticated security routes. Existing client handles step-up. Security/follow-up tests passed 12/12. | Approved mandatory MFA rollout remains separate; existing sessions are not universally revoked by enrollment. |
| 9-15 overdue backup classification | Medium | Legacy incomplete packages with timestamps could suppress overdue warnings even after overview/retention were fixed. | Shared trusted recovery-point predicate now gates status, reminders, Action Center and metadata report. Regression proves incomplete data remains overdue. | Live scheduling remains X-04. |
| 9-16 bulk event pagination | Medium availability | Millisecond conversion of microsecond event cursors could repeat a full page indefinitely, holding the accrual transaction. | Exact textual timestamp, same-timestamp page regression and successful 2,000-employee workflow benchmark. | 2,000 confirmed enrollments reconciled in 5.577 s; retry created zero lots. |
| 9-14 invalid date exception | Low | Rotation and Insights refinements called `toISOString` on invalid dates. | Check valid epoch before conversion; malformed policy/API and scope-date regressions pass. | Shared error middleware still required for unexpected errors. |

## Source boundaries inspected

Authentication uses Argon2id verification (including a dummy hash for missing
accounts), purpose-bound MFA challenges, HttpOnly cookies, current session
versions, active role/site checks and effective permissions per request. Logout
revokes server access. SameSite=Lax and the explicit Origin allowlist depend on
the enforced same-site production topology. SameSite=None is unsupported.

TOTP uses 20-byte random secrets, RFC-compatible SHA-1/6-digit/30-second codes,
±one time window and row-locked monotonic replay prevention. Secrets are sealed
with authenticated encryption and user-bound context. Recovery codes are random,
digested and consumed transactionally. Recovery links carry only a random token
in a URL fragment, store its digest and expire in an hour. Public completion
rechecks current account activity, current MFA and current protected role.

Governance uses backend delegation ceilings and protected identities. Custom role
editing cannot raise IT field audience or grant confidential business authority.
Role revisions and current target checks protect edits. Scope and field visibility
remain independent. Restore and report archives do not grant business sign-in.

OAuth state is random, hashed, session/actor/provider/redirect-bound, expiring and
consumed before exchange. Credentials are context-bound encrypted values. Provider
URLs are code-defined; authenticated requests do not follow arbitrary redirects.
Account replacement is refused while historical files depend on a connection.
Signed scheduler requests bind timestamp, nonce and body, use constant-time
comparison and persist nonce uniqueness. Restore remains CLI-only.

Static search found no executable template rendering, `dangerouslySetInnerHTML`,
`eval`, browser token storage or private API caching paths in the inspected
application source. PWA caches shell assets; API requests use NetworkOnly.
This is source evidence, not proof that every possible dependency behavior is safe.

## Dependency evidence and limits

Advisory [GHSA-2756-j7rr-9464](https://github.com/advisories/GHSA-2756-j7rr-9464)
identifies unzipper ≤0.12.3 and patched 0.12.4. Registry metadata on 2026-12-11
reported latest 0.12.5. ExcelJS remains latest 4.4.0 and requests ^0.10.11, so a
reviewed scoped override was needed. The change removed fstream/rimraf's old
extraction dependency path. No untrusted extraction feature was added.

Remaining advisory paths include glob ignore/braces/cancellation and minimatch
pattern amplification/escape semantics. ESDMS archive creation uses generated
entry names and direct append; it does not glob user file paths. ExcelJS upload
parsing uses bounded in-memory ZIP parsing, not directory extraction. Workbox
build and nodemon/migration globs come from trusted repository configuration.
No administrator-authored glob/SQL/script pattern is accepted. Upstream major
version changes require compatibility review; npm's proposed old archiver/ExcelJS
versions were rejected. These are documented residual advisories, not waived tests.

## Mandatory production prerequisites

Verified account-owner recovery delivery is still missing. Manual link handover
is not equivalent. Mandatory CEO/IT MFA is locally configurable but not enabled
in production. Confirm enrollment, independent recovery codes, protected
lost-device procedure and rollout ownership before activation. No production
key, account integration or mandatory policy was activated in this audit.


Latest dependency audits returned eight backend and four frontend moderate
package findings, zero high/critical in either package. Redacted all-history scan
reviewed 159 commits before final documentation checkpoints and found the same
four known synthetic fixtures; values were not printed. New source changes were
reviewed separately. Attendance review permission is deliberately site-wide;
`attendance.view_department` alone does not grant review/evidence authority.
Cross-site reviewer and department-only reader refusals are covered in
`attendance.test.js`; this follows the existing documented Attendance boundary.

## Source index and implementation status

All fixed findings below are exercised by the complete 1,044/1,044 backend run;
the dependency override also passed the complete frontend run. Regression names
in the register identify the targeted cases. Source paths are repository-relative.

| Finding | Affected source | Status |
|---|---|---|
| 9-01 | `backend/scripts/run-tests-with-disposable-db.js` | Fixed |
| 9-02 | `backend/src/modules/backup/backup.service.js`, `backup-restore.js` | Fixed |
| 9-03 | `backend/scripts/scheduler-tick.js` | Fixed |
| 9-04 | `backend/package.json`, `backend/package-lock.json` (ExcelJS dependency) | Patched override, compatibility verified |
| 9-05 | Backend/frontend lockfiles, archive/build tool transitive dependencies | Residual moderate advisories; reachability constrained, not silently waived |
| 9-06 | `backend/src/modules/ipo/ipo.repository.js`, `ipo.service.js` authoritative previous-price path | Fixed |
| 9-07 | `backend/scripts/provision-backup-role.sql` | Fixed |
| 9-08 | `backend/src/modules/backup/backup-restore.js` | Fixed |
| 9-09 | `backend/src/modules/backup/backup-restore.js` neutralization | Fixed |
| 9-10 | `backend/src/shared/reports/center.service.js` | Fixed |
| 9-11 | `backend/src/modules/auth/security.service.js` | Fixed |
| 9-12 | `backend/src/modules/auth/security.service.js` | Fixed |
| 9-13 | `backend/src/modules/auth/security.routes.js` | Fixed |
| 9-14 | `backend/src/modules/rotation/rotation.policy.js`, `backend/src/modules/workforce-insights/insights.scope.js` | Fixed |
| 9-15 | `backend/src/modules/backup/recovery-point.js`, `backup.jobs.js`, `backup.actions.js` | Fixed |
| 9-16 | `backend/src/modules/attendance/attendance.read-model.js`, `backend/src/modules/rotation/rotation.accrual.js` | Fixed |

Classification: zero critical findings identified, seven high findings remediated
(including one high dependency advisory), seven medium findings remediated, one
low finding remediated and one residual moderate advisory group (12 affected
package findings across both audits). No identified unremediated exploitable
high/critical finding remains in this review. This is bounded review evidence,
not a guarantee of security or production release approval.


Final post-documentation all-history scan: five findings. Four are the known
synthetic test fixtures; the fifth is `generic-api-key` matching ordinary provider
verification prose in EXTERNAL_VERIFICATION.md (commit `c73bd0c`, lines 53–54).
The prose has no secret value or assignment and was inspected as a false positive.
No scan rule was suppressed and history was preserved. This supersedes the
pre-documentation count for final handover, without reclassifying test values as
production credentials.


## Independent acceptance review additions (2026-12-12)

| Finding | Severity | Fix and regression |
|---|---|---|
| A-1 backup role misses tables added by later migrations | Medium availability | `provision-db-roles.sql` re-grants per-table/sequence `SELECT` to an existing `esdms_backup` on every release; never creates or alters it. `db-privilege-boundary.test.js` |
| A-2 module export endpoints bypassed export admission | Medium resource exhaustion | Shared `acquireExportSlot`/`exportSlot` across Report Center and module endpoints; `REPORT_EXPORT_CONCURRENCY` (1–3). `report-center.test.js` |
| A-3 recovery status says valid for a protected account without MFA | Low UX | Recorded only |

Codex's 15 findings were re-read and their fixes judged correct; no
regression of existing protections was found. See PHASE9_ACCEPTANCE_REVIEW.md.

### Phase 9.1 (2026-12-12)

| Finding | Severity | Fix and regression |
|---|---|---|
| A-4 committed create reported as a failure; retry duplicates | Low (integrity of user intent) | Single-connection Gate Pass detail; per-user `Idempotency-Key` on Gate Pass and Material Demand creates (unique index; cross-user keys never resolve). `create-idempotency.test.js` |
| A-3 recovery status disagreed with completion | Low UX | Neutral `operatorRequired` flag only for valid tokens; unknown tokens unchanged. `privileged-security.test.js`, `security.test.jsx` |
