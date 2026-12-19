# V2 architecture decisions and migration notes

The repository-wide decision log is `docs/DECISIONS.md`; this file records
decisions specific to the V2 upgrade. Format: context → decision → consequence.

## V2-ADR-001 — Isolated, password-authenticated PostgreSQL for tests and dev (Phase 0)

**Context.** The backend suite drops and recreates the cluster-wide
`esdms_runtime` role and checks that a wrong password is refused. On a shared
cluster with trust authentication, that harms other projects and one test can
never pass.

**Decision.**
- `ops/local-postgres/cluster.sh` creates private SCRAM clusters: `test` on
  port 55432 and `dev` on 55433.
- The disposable-DB test runner refuses any cluster that hosts non-test
  databases.
- The dev database is released with the real `db:release`, so local
  development runs as `esdms_runtime`.

**Consequence.** Tests can no longer reach a shared cluster by accident. The
failing auth test passes unchanged. CI uses a job-private `postgres:17` service.

## V2-ADR-002 — `pg_temp` last in `esdms_schema_migration_state` (Phase 0)

**Context.** DEFERRED_WORK #7: the SECURITY DEFINER function pins
`search_path = pg_catalog, public` without `pg_temp`, so `pg_temp` is searched
implicitly first. It isn't exploitable (the body only touches qualified
relations), but the platform audit had to carry a reviewed exception.

**Decision.** The new migration `1787438000000_schema-state-search-path`
sets `search_path = pg_catalog, public, pg_temp` with `ALTER FUNCTION`. It
doesn't change the function body, owner or grants. The platform audit
exception is removed.

**Consequence.**
- The expected migration level is now 49.
- Readiness requires a `db:release` on every environment, as for every
  migration.
- `down` is forward-only (it throws), matching recent migrations.

## V2-ADR-003 — Dependency advisory policy (Phase 0)

**Decision.**
- Apply `npm audit fix` without `--force` (semver-compatible lockfile updates only).
- Raise exact pins deliberately where the fix stays in the same minor line:
  `multer` 2.4.0 → 2.5.0 and `sharp` 0.35.4 → 0.35.6.
- Never accept an audit "fix" that is really a **downgrade** of a direct
  dependency (archiver → 0.19, exceljs → 1.7, nodemon → 3.1.11,
  vite-plugin-pwa → 1.1).

**Accepted residual advisories (reviewed 2026-12-09):**
- **`unzipper`** (high, GHSA-2756-j7rr-9464, zip slip in `Extract`, ≤0.12.3).
  Re-investigated in Phase 2:
  - `unzipper` **is loaded into memory** when exceljs is imported, because
    exceljs's node entry requires `WorkbookReader`.
  - It **is never exercised**: ESDMS reads XLSX only with
    `workbook.xlsx.load(buffer)`, which uses JSZip in memory. That covers
    employee import (`employee-import.service.js`).
  - The import path is also bounded: multipart byte limit, `assertBoundedZip`
    before parsing, and row/column limits.
  - exceljs's own streaming reader calls only `unzip.Parse()`, which streams
    entries in memory. It never uses `Extract`, the function that writes to
    disk and carries the vulnerability.
  - Nothing in ESDMS calls `WorkbookReader`, `xlsx.read*` or `unzipper`.
  - **Mitigation:** `test/xlsx-parser-reachability.test.js` fails if any
    source starts using those APIs, and also proves `xlsx.load` calls no
    `unzipper` function.
  - **Not done:** an `overrides` jump to unzipper 0.12.5. exceljs pins
    `^0.10.11`, and a cross-major override would change untested code that
    ESDMS never calls. Revisit when exceljs ships a fixed range, or if
    streaming import is ever needed.
- `archiver` → `archiver-utils`/`readdir-glob`/`glob`/`minimatch` (moderate):
  glob-based file collection. ESDMS appends in-memory buffers only and passes
  no user-controlled glob patterns.
- `nodemon` → `minimatch` (moderate): dev-only file watcher.
- Frontend `workbox-build`/`eslint` → `glob`/`minimatch` (moderate):
  build-time tooling only; nothing ships to the browser.

CI fails on critical advisories and prints the full report for review.

## V2-ADR-004 — PWA install and update UX (Phase 1)

- **One shared state module** (`frontend/src/shared/pwa/pwa-state.js`,
  `useSyncExternalStore`). It's initialised in `main.jsx` before the first
  render, because Chromium fires `beforeinstallprompt` once and early.
- **Honesty rules:**
  - Installed means standalone display mode or the browser's `appinstalled`
    event, nothing else.
  - An accepted native prompt shows "Installing…" until `appinstalled`
    arrives.
  - There is no auto-prompt: every prompt follows a click.
  - iOS/Safari get instructions and never a success claim.
- **Update mode changed from `autoUpdate` to `prompt`.** A waiting service
  worker activates only when the user clicks "Reload to update", so a
  half-filled form is never lost to a silent reload. The service worker's
  caching rules (`/api/` NetworkOnly, navigation-fallback denylist) are
  unchanged.
- **The offline banner states plainly that nothing loads or saves.** ESDMS
  has no offline data mode, and none was added.
- **No dependency added.**

## V2-ADR-005 — Module registry and lifecycle (Phase 2A/2B)

- **Definitions are code, state is data.** Per-module manifests are collected
  by `module-registry.js`; only lifecycle state lives in `module_states`.
  Nothing executable is ever stored or uploaded.
- **No row means ENABLED.** Migrating doesn't change behaviour.
- **Enforcement is per request on the server.**
  - `moduleGate(id)` sits in front of each router; it applies the
    company-wide state before authentication, so public endpoints are covered
    too.
  - Site rows are enforced in `authenticate()` once the caller's site is
    known.
  - Existing sessions are affected immediately.
- **Status codes:**
  - READ_ONLY allows GET/HEAD/OPTIONS only (409 `MODULE_READ_ONLY`).
  - DISABLED and MAINTENANCE return 503 `MODULE_UNAVAILABLE`, marked as
    expected so they are not logged as server errors.
- **Coherence over cascades.** A batch is validated as the resulting
  configuration: ENABLED needs dependencies ENABLED, and READ_ONLY needs them
  at least READ_ONLY. That's also how the procurement chain's real cycle is
  handled (Demand final approval generates the IPO). The UI shows the
  dependents; nothing is changed implicitly.
- **DISABLED is refused while in-progress work exists.** READ_ONLY or
  MAINTENANCE remain available, so open work is never stranded (P-14 default).
- **Background jobs:** outbox jobs of a company-wide DISABLED/MAINTENANCE
  module are skipped by `claimBatch` and stay PENDING. Site-level states
  don't pause jobs, because jobs aren't site-addressed consistently.
- **Audit:** every change is in `governance_audit_log`
  (`MODULE_STATE_CHANGED`, scoped like configuration changes) and needs a
  reason and explicit confirmation. Changes are serialized with an advisory
  lock.
- **Permissions:** new `modules.view` and `modules.manage`, granted to CEO
  only. Company-wide changes need company-wide authority (CEO now, IT Manager
  in 2D). Other holders are limited to their own site.

## V2-ADR-006 — Company-defined roles (Phase 2C)

- **The 8 existing roles become read-only system roles** with unchanged
  permissions. A trigger blocks renaming, reclassifying or deleting them.
  Roles are archived, never deleted. To customise one, duplicate it.
- **Field audience replaces role-name checks.** `roles.field_audience`
  (ALL/HR/MANAGEMENT/NONE) replaces the HR / UPPER_MANAGEMENT name checks
  that controlled custom-field and profile visibility (`profile.service`,
  `reports.service`, `workforce-config.service`).
  - The mapping is exact for the existing roles: CEO → ALL, HR → HR, Upper
    Management → MANAGEMENT, the rest → NONE.
  - A database CHECK reserves ALL for CEO.
  - A custom role gets NONE or its editor's own audience.
- **Role-name checks kept on purpose (genuine invariants):**
  - CEO as company-wide scope (`workforce.authorization`,
    `department-scope`, `supply-chain-scope`, `users.service` site checks).
  - CEO and UM account protection (`users.authorization`).
  - These are protected-role semantics, not capabilities, and custom roles
    never acquire them.
- **Ceilings reuse the existing delegation rule** (`canDelegatePermissions`):
  a role can contain only permissions its editor holds and that aren't
  reserved. Editing also requires that the role's *current* permissions are
  delegable, so nobody edits a role above their authority.
  - `roles.manage` and `modules.*` join the reserved list.
  - `roles.view` doesn't: the full catalog is visible to HR and UM.
- **Defaults don't widen anyone.**
  - `roles.view` goes to CEO, HR and UM.
  - `roles.manage` goes to the CEO only; HR/UM get it by explicit CEO
    delegation, matching "authorized HR, UM and IT staff".
  - A first draft granted `roles.manage` to HR and UM by default. Because it
    is reserved, that made UM accounts administrable only by the CEO, and the
    existing governance tests caught the change. It was corrected before
    commit.
- **Site ownership:** a role created below company level belongs to its
  editor's site and is assignable only there. Company-wide roles are a
  company-wide authority (CEO now, IT Manager in 2D).
- **Assignment is data-driven.** It replaces `ASSIGNABLE_ROLES`: any active,
  non-protected, site-compatible role within the assigner's ceiling.
  Protected roles (CEO) are still invalid at validation (400), so the
  existing contract holds.
- **Templates are code-defined suggestions,** filtered by the viewer's
  ceiling. Admin Lead deliberately contains no attendance capability until
  Phase 3.
- **Effective preview:** role ∪ individual GRANTs ∪ bundles − DENYs, the
  same rule as `effectivePermissionExists`.

## V2-ADR-007 — Protected IT Manager authority (Phase 2D)

- **`IT_MANAGER` is a protected system role.** It isn't assignable through
  ordinary user management (400 at validation, like CEO).
  - Its permissions are administration only: `cms.*`, `modules.*`,
    `roles.*`, `users.*`, `permission_overrides.*`, departments and
    positions.
  - It has no business-data permission (employees, compensation, contracts,
    procurement, gate pass, IT authority).
- **Designation ≠ authority.**
  - HR (`it_authority.request`) asks for an employee's linked login. The
    current position is shown to the CEO for review.
  - Only the CEO (`it_authority.approve`, CEO-only and reserved) approves,
    rejects or revokes.
  - Nobody can request, approve or revoke for their own account. A DB CHECK
    also stops the target being the requester or the decider.
  - One pending request per user (partial unique index).
  - Approval and revocation bump `session_version`, so existing sessions
    sign in again.
- **Bootstrap:** `npm run user:bootstrap-it-manager -- --confirm=<email>`
  designates the first IT Manager on behalf of the permanent CEO. It
  refuses if any IT Manager already exists, and it's audited
  (`via: bootstrap-script`).
- **Company-wide administration:** the IT Manager has it through one helper,
  `hasCompanyWideAdministration()`. It covers user lists and site scope,
  module states, company-wide roles and the Audit Center. CEO business-data
  scope checks (`workforce.authorization`, demand/catalog/supply-chain
  scope) are deliberately unchanged.
- **Protections:**
  - CEO accounts stay protected from everyone.
  - IT Manager accounts are protected from everyone except the CEO.
  - CEO-authored DENY overrides can still only be replaced by the CEO.
- **Delegation:** as the delegated application administrator, the IT
  Manager may grant any permission except `it_authority.*`. It can't act on
  its own account, on the CEO, or on other IT Managers. This is broader
  than the "only what you hold" rule for other administrators, and the
  company must confirm it (OPEN_DECISIONS P-15).

## V2-ADR-008 — TOTP MFA, step-up and privileged recovery (Phase 2E)

**Why TOTP.** It's free (no SMS provider), works offline in standard
authenticator apps, and can be built with the Node standard library: RFC 6238
SHA-1, 6 digits, 30 s, ±1 step. The RFC 4226/6238 reference vectors pass.
No dependency was added; the QR code uses the existing `qrcode` package.

**Storage.**
- TOTP secrets are AES-256-GCM sealed with `SECURITY_MASTER_KEY`, with the
  user id as AAD. This is a key separate from cloud-storage credentials.
- Recovery codes and recovery tokens are stored only as SHA-256 digests.
- The last accepted time step is stored per user, so a code can never be
  replayed.

**Sign-in.** For MFA accounts a correct password returns only a 5-minute,
purpose-bound challenge (no cookie). `POST /auth/login/mfa` with a TOTP or a
single-use recovery code issues the session.

**Step-up.**
- `POST /security/step-up` takes the password, plus a code when MFA is on.
- It issues a 10-minute HttpOnly, SameSite=Strict cookie scoped to `/api`,
  bound to the user and the session version.
- `requireStepUp()` guards module changes, role create/edit/archive and IT
  authority decisions. With `requireMfa` it also guards password recovery
  and MFA resets.
- Failures are audited (`STEP_UP_FAILED`) and rate-limited per user
  (10 per 15 min).
- The client prompts automatically and retries once.

**Privileged recovery.**
- **Who:** `security.recovery.initiate` (CEO, IT Manager). The initiator
  must have MFA. A reason is mandatory, and there's a limit of 5 per hour.
  Nobody can recover their own account.
- **The token:** single-use, valid 60 minutes, delivered in the URL
  fragment. Starting a recovery revokes the target's sessions.
- **Completion:** the owner sets their own password on the public `/recover`
  page. The initiator never sees or sets a password.
- **Owner proof:** if the target uses MFA, completing needs the target's own
  TOTP or a recovery code, so the initiator can't finish alone. That's why
  CEO and IT Manager accounts can be recovered in the app only when they have
  MFA. Otherwise the documented operator procedure applies (below).
- **Notices:** in-app security notices go to the owner and to every
  CEO/IT account. Everything is audited.
- **No impersonation:** there is no impersonation feature.

**Lost authenticator.**
- The owner can use a recovery code.
- `security.mfa.manage` resets another account's MFA, which revokes its
  sessions and notifies people.
- An IT Manager's MFA can be reset only by the CEO.
- The CEO's MFA is never reset in the app.

**Operator procedure (CEO locked out of password and MFA and recovery
codes).** This is a deliberate offline path, run only with a
positively-identified environment and a backup:
1. Confirm identity with the company out of band.
2. On the release operator machine, with `MIGRATION_DATABASE_URL`, run in
   one transaction: `DELETE FROM user_mfa WHERE user_id = '<ceo id>'`; set a
   temporary `password_hash` (argon2id, e.g. via `node -e` with the
   `argon2` package) with `must_change_password = true` and
   `session_version = session_version + 1`; insert a
   `governance_audit_log` row (`MFA_RESET`, metadata
   `{"via":"operator-procedure", "reason":...}`).
3. The CEO signs in, changes the password and re-enrolls MFA.

**Not activated.** MFA enrollment is optional. Mandatory enrollment for
privileged roles is a one-line policy change, held until a company rollout
and recovery plan is approved (OPEN_DECISIONS P-12, P-16).

**Pending external piece (X-05).** No verified email channel exists yet, so
the initiator hands the link over manually. The design already limits what
that exposes: owner proof for MFA accounts, revoked sessions and notices.

## V2-ADR-009 — Phase 2 security follow-up: delegation classes and the MFA policy

**Three permission classes.**

| Class | Examples | Who may grant |
|---|---|---|
| Protected authority | `it_authority.*`, `security.*`, and the CEO/IT_MANAGER roles themselves | CEO only (roles: CEO approval workflow / bootstrap) |
| Confidential business data | `compensation.*`, `contract.*`, `employee_documents.*`, `business_history.*`, `workforce.export`, `procurement.view_prices/pricing/purchase`, and non-NONE field audiences | CEO; others only if they hold it (standard rule); **never the IT Manager** |
| Ordinary and administrative | Everything else (operational modules, `users.*`, `roles.*`, `modules.*`, CMS) | CEO; IT Manager; others only what they hold and that isn't reserved |

**Why the IT Manager is limited.** Administering access is not the same as
being entitled to business data. Without this line, the IT Manager could
create an account (a proxy) or a custom role and route pay, contract,
document or price access to it. Every grant path goes through
`canDelegatePermissions`: overrides, bundles, role creation/editing, role
assignment and account creation. So no proxy route remains.

**Still true:**
- An explicit DENY wins over roles, and a CEO-authored DENY can't be changed
  by the IT Manager.
- CEO/IT accounts are out of the IT Manager's reach.
- IT_MANAGER/CEO roles are invalid in ordinary assignment (400).
- Test: `phase2-followup.test.js`.

**Mandatory MFA (built, not enforced).**
- `MFA_REQUIRED_ROLES` (e.g. `CEO,IT_MANAGER`) makes affected accounts
  enroll before any permission-protected action (`MFA_ENROLLMENT_REQUIRED`;
  the client redirects to `/security`).
- It never blocks sign-in, so the policy itself can't lock anyone out.
- Lost devices are covered by recovery codes, CEO-only reset for IT, and the
  operator procedure for the CEO (V2-ADR-008).
- Default empty; the production rollout needs owner approval (P-16).

**TOTP review.**
- Codes are replay-protected (stored last step); secrets are AES-256-GCM
  with the user id as AAD.
- RFC 6238 vectors verified; standard `otpauth://` URI.
- Rate limits: per user on step-up and enrollment, per IP on sign-in, and
  now **per account** on the second sign-in step (10 failures / 15 min,
  whatever the source IP).

**Interim limitation.** A manually delivered recovery link is not a
verified owner-notification channel (X-05 stays open).

## V2-ADR-010 — Attendance module (Phase 3)

Full design: `docs/v2/ATTENDANCE.md`. Key decisions:

- **Independent module.** It depends only on Workforce, which it reads via
  `workforce/workforce.read-model.js`. Leave is optional, read via
  `leave/leave.read-model.js` and omitted when Leave is unavailable. That
  avoids a hard dependency that would make attendance unusable when an
  unrelated optional module is off.
- **No fabricated data.** Nobody is enrolled and no records are created by
  the migration. HR enrolls explicitly, with effective dates.
- **Company calendar dates.** One record per employee per date across all
  sites (DB unique), so transfer days can't duplicate. Site and department
  are snapshotted on the record.
- **Statuses carry a fixed semantic category.** Reports and future
  entitlement rules use the category, never display names. Credit is
  informational until rotation policy is confirmed. Archiving keeps
  history.
- **Explicit marking only.** Finalize is refused while anyone is unmarked.
  Drafts use revision checks with idempotent replay; finalize is idempotent.
- **Finalized attendance is never silently overwritten.** Every change is an
  append-only amendment with the original value, a record revision bump, an
  `AMENDED` event and an audit entry. Corrections can't be self-decided, and
  concurrent decisions can't both apply.
- **Correction window is optional** (NULL by default, P-08). Until it's set,
  there's no age lock, but the audited amendment path is still required.
- **Event feed without a sequence.** The runtime role has no sequence
  privileges, so `attendance_events` uses UUIDs ordered by
  `(created_at, id)`. Consumers use an overlap window and stay idempotent by
  `(record, revision)`.
- **Reminders are opt-in per site policy and idempotent per site/date/user.**
  They run in an in-process interval: best-effort, but safe on restarts and
  with multiple instances because of idempotency. A durable external
  scheduler is Phase 8's concern (X-04).
- **Shared infrastructure reused:** the governance audit log (ATTENDANCE_*
  actions), the IN_APP outbox via `resolveEligibleRecipients` (respects DENY
  and activity), ExcelJS with `sanitizeCell`, and `WORKFORCE_EXPORT_GENERATED`
  for export auditing.

## V2-ADR-011 — Rotation and leave entitlements (Phase 4)

Full design: `docs/v2/ENTITLEMENTS.md`. Key decisions:

- **Extend, don't replace.** `rotation_policies`, `leave_types` and
  `leave_requests` keep their identity and endpoints. Rules move into
  immutable, never-backdated **versions**. The pre-V2 rotation ledger is
  preserved and keeps working until an employee's opening balance is
  confirmed.
- **One shared ledger, two owning modules.** `shared/entitlements/ledger.js`
  is infrastructure like audit:
  - immutable lots plus per-day allocations, in integer centi-days;
  - balances derived at read time, so expiry is right with no scheduler;
  - soonest-expiry-first consumption;
  - an advisory lock per employee and module.

  Rotation owns accrual and rotation configuration; Leave owns categories
  and the leave **and** rotation request workflow.
- **Module independence.**
  - Rotation reads Attendance only through `attendance.read-model.js`. While
    Attendance (or Rotation) is unavailable, affected employees stay in
    `module_event_cursors.pending_subjects` and are reconciled later, and
    earned entitlement is untouched.
  - Leave learns about rotation setup only through `rotation.read-model.js`.
  - Rotation requests need Rotation enabled; leave requests don't.
- **Deterministic accrual.**
  - Accrual recomputes completed cycles from current finalized facts, so
    duplicate or out-of-order events can't double-count.
  - An existing cycle's lot is never re-dated, so its expiry never moves.
  - A cycle undone by a correction is reversed if unused, otherwise flagged
    for HR reconciliation. Nothing goes negative.
  - A cycle completed at the cap is stored with 0 credit, so it can't be
    granted retroactively.
- **Reservation at approval.** Pending requests are only shown as demand.
  Approval re-validates coverage day by day under the ledger lock, and
  rejects overlap.
- **Cancellation.** Days already taken stay used; the rest are released.
- **Amendment.** A new request replaces the original atomically when it's
  approved.
- **Explicit state machine.**
  - Dedicated endpoints per transition; no generic PATCH.
  - Row lock plus expected state (and optional revision) on every
    transition.
  - Only the current stage's reviewer decides, and never on their own
    request.
  - UM transfer targets must hold `leave.review_transferred` (DENY applied),
    be active, be in scope for the employee's site, and be neither the
    employee nor the transferring user.
- **Confidentiality.**
  - Internal notes and internal attachments are filtered in SQL.
  - Message text is plain text, rendered as text.
  - Notification payloads and exports never contain reasons, conversation
    text or attachments.
  - Employee leave and rotation data permissions joined the
    confidential-data delegation class (V2-ADR-009), so the IT Manager
    can't hand them out.
- **Defaults widen nobody's business authority.**
  - Every login role gets its own self-service.
  - HR gets management.
  - UM gets `leave.view` + `leave.review_transferred`; the UM default
    `leave.approve` was removed (P-20).
- **Shared building blocks extracted** (no behaviour change):
  - xlsx import safety (`shared/reports/xlsx-import.js`);
  - workbook layout (`shared/reports/workbook.js`);
  - file signatures (`shared/http/file-signatures.js`);
  - notify helpers (`shared/notifications/notify.js`).

## V2-ADR-015 — Cloud backup, disaster recovery and durable scheduling (Phase 8)

Full design, drill and status: `docs/v2/BACKUP.md`. Key decisions:

- **Separate identities.** Backups read through `esdms_backup` (LOGIN,
  BYPASSRLS, `pg_read_all_data`, no write or create), provisioned by the
  operator with `scripts/provision-backup-role.sql`, never by `db:release`.
  Only the backup worker holds `BACKUP_DATABASE_URL`; the API and the
  runtime role gain no backup privilege, and no RLS or grant was weakened.
- **One snapshot.** `pg_export_snapshot` + `pg_dump --snapshot`; file
  references are read in the same snapshot. A missing or altered file makes
  the backup PARTIAL; a database-only backup is labelled as such and is
  never a complete recovery package.
- **Encryption with offline keys.** ESDMS-BACKUP v1: per-backup data key
  wrapped per custodian (X25519 + HKDF-SHA256 + AES-256-GCM), parts in
  4 MiB AES-256-GCM chunks with bound AAD. The worker holds public keys
  only; private keys stay with custodians, never in the database or beside
  the backup.
- **Worker, not web request.** The scheduler and the API only enqueue;
  `npm run backup:worker` claims runs with a lease and retries a bounded
  number of times.
- **Durable, timezone-aware schedules** in `job_schedules`, off by default,
  claimed atomically; a signed (HMAC, nonce, 5-minute window) tick endpoint
  that answers 404 without `JOB_RUNNER_TOKEN`. Recommended production
  runner: a Render cron job (needs approval; not created).
- **Scoped archive identity** (T-06): role ARCHIVE_SERVICE, inactive user
  that can't sign in, read/export permissions from an allowlist only (no
  approval, user, role, security, IT authority, CMS, module or backup
  permission), explicit site and department.
- **Restore only by CLI** into an empty `esdms_restore*` database on a
  local non-default-port cluster, followed by side-effect neutralization
  and verification. No restore endpoint; production restore stays a
  two-person runbook.
- **OneDrive** joins Dropbox and Google Drive for backups only (delegated
  `Files.ReadWrite`, no mail or calendar scopes).

## V2-ADR-014 — Reports & Exports Center (Phase 7)

Full design: `docs/v2/REPORTS.md`. Key decisions:

- **Modules own reports; the center orchestrates.** Each report is a
  trusted provider in `<module>.reports.js` that calls the module's own
  render function or service. The center adds discovery, filter validation,
  packaging, history, audit and limits, and never reads business tables.
  No administrator-authored SQL, uploads or plugins.
- **Existing exports were refactored, not replaced.** Every module report
  became `render*(…, workbook)`; the old endpoints wrap it with their
  original URL, permissions and audit. Workforce and Procurement exports
  moved to the shared professional layout (their header is now row 5).
  Procurement price redaction stays a query-projection decision.
- **All-or-nothing exports.** Every selected report is authorized and
  validated before generation; one refusal refuses the whole request. No
  silent partial files.
- **No stored files.** Generated in memory and streamed. History keeps
  metadata only; "download again" regenerates under current permissions, so
  there are no expiring links, temporary files or stale authorizations.
- **Separate authorities.** New export permissions are owned by their
  modules (`gate_pass.export`, `driver.export`, `vehicle.export`,
  `material_catalog.export`, `users.export`, `cms.audit.export`) plus
  `report_center.audit` for history metadata. The IT Manager's
  administration permissions grant no workforce, payroll or procurement
  reports (tested).
- **Monthly register from the roster.** Unmarked, not expected and future
  days are distinguished; nothing missing is counted as absent.
- **Synchronous generation.** Measured under 1.5 s for the heaviest
  synthetic exports (2,000 employees). Bounded by per-user and server-wide
  concurrency, row and size limits. No queue was added.
- **Manifest `reports` field removed.** It duplicated, and partly
  contradicted, the provider registry, and nothing read it.
- **Tests read ZIPs with `jszip`,** which ExcelJS already installs. It is
  test-only; no production dependency was added.

## V2-ADR-013 — Notifications, Action Center and jobs (Phase 6)

Full design and interfaces: `docs/v2/NOTIFICATIONS.md`. Key decisions:

- **One outbox.** `notification_outbox` stays the only delivery store and
  gains a PUSH channel. Preferences and push fan-out are applied inside
  `enqueue`, so every producer, old or new, follows the same rules.
- **A code registry of events, not templates.** Each module declares its
  events (title, whitelisted summary, in-app link, category, priority,
  mandatory, channels). The feed never returns raw payloads, and the push
  lock-screen text is the generic title only. An administrator template
  editor is deferred: it would need a non-executable format and review.
- **Read state is per user** (`notification_reads`), so notices addressed
  to a role at a site work. Reading never changes a business record.
- **Preferences only remove deliveries.** Mandatory events (security
  notices, direct assignments, required answers) ignore opt-outs. Push is
  off by default; the browser permission is requested only on a click.
- **The Action Center has no state of its own.** Providers call each
  module's existing authorized list services; items disappear when the
  module's record changes, and nothing is approved or completed from it.
  The homepage attention counts are the Action Center summary, so they
  can't disagree. A failing provider is shown as "couldn't check", never 0.
- **Jobs.** One registry, one bounded runner (advisory lock per job,
  `job_runs` per company date), entered by a best-effort timer, a CLI and a
  token-protected HTTP endpoint for the Phase 8 scheduler. No production
  schedule is claimed.
- **Honest provider states.** Notification Management shows Configured, Not
  configured, Simulated or Not available, with real counts only. Only
  definite failures can be retried; UNCERTAIN external deliveries are never
  resent from the UI.
- **web-push 4.0.0** (maintained, standards-based VAPID, small dependency
  tree: http_ece, jws, asn1.js, https-proxy-agent). `npm audit --omit=dev`
  shows no advisory for it or its dependencies (the existing glob/minimatch/
  unzipper findings are unchanged, see V2-ADR-003).

## V2-ADR-012 — Dashboards and Workforce Insights (Phase 5)

Full design: `docs/v2/DASHBOARDS.md`. Key decisions:

- **A registry, not a page builder.** Widgets are declared in module
  manifests and composed by the server from effective permissions (DENY
  applied), the user's employee link and module state. Personal layouts only
  hide optional widgets or reorder them. App-wide settings are ordinary
  `dashboard.configure` authority (IT Manager/CEO) and grant no data.
- **Each widget uses its own module's authorized API.** The frontend
  registry lazily loads one component per widget, inside an error boundary,
  so a failing module never breaks the page.
- **Workforce Insights is a separate module.** It depends only on
  Workforce and reads Attendance, Leave and Rotation through their
  extended read models, only while each is available. It never writes their
  data. Rotation exposes a progress snapshot written by its own accrual, so
  dashboards don't recompute cycles.
- **One exclusive classification per employee and date**, shared by every
  chart, drill-down and export, with published definitions. Confirmed
  attendance wins over plans; unknown is never shown as zero.
- **No chart library.** Small SVG/CSS charts with text legends, values,
  tables and patterns for planned states. This adds no dependency or attack
  surface, and the dashboard code is split into small lazy chunks.
- **Confidentiality.** Names and dates only; never reasons, documents or
  pay. Calendar access alone doesn't reveal pending requests or attendance.
  All insights data permissions are in the confidential delegation class.
- **Staffing thresholds are advisory and audited.** Leave Review shows the
  warning; approval is never blocked (P-09).
- **One homepage for everyone.** It replaces the old redirects; the Gate
  Pass office dashboard moved to `/gate-pass-dashboard`, and the guard desk
  and Workforce pages are unchanged.
- **Phase 4 follow-up fixes:**
  - a confirmed employee's policy change can't be backdated;
  - a change to an approved request can't be approved once the original has
    started;
  - rotation progress is withheld while accrual is paused.

## Migration notes

| Migration | Phase | Notes |
|---|---|---|
| `1787457000000_create-idempotency` | 9.1 | Nullable `client_request_id uuid` on `gate_passes` and `material_demands`, with partial unique indexes `(created_by_user_id, client_request_id)`. A create carrying an `Idempotency-Key` header returns the record that user already created with that key (200) instead of a duplicate; concurrent identical requests resolve to one row. No new table, grant or RLS change; existing rows keep NULL. Readiness checks both indexes. Verified clean (test runs). |
| `1787449000000_backup-recovery-scheduling` | 8 | New tables `job_schedules`, `scheduler_nonces`, `backup_settings` (singleton), `backup_destinations`, `backup_runs`, `backup_uploads`, all with RLS and runtime access via provisioning; runs, uploads and nonces cleared by the QA reset, settings, destinations and schedules preserved. `job_runs.trigger` adds `SCHEDULE`; `cloud_storage_connections` adds provider `onedrive`. System role `ARCHIVE_SERVICE` and inactive user `archive.service@esdms.invalid` (no permissions). Permissions `backup.*` (§9 of BACKUP.md; downloads and recovery authorization CEO only); backup audit actions with NULL scope. Schedules are created disabled. `esdms_backup` is NOT created by the migration (operator script). Verified clean (test runs) and upgraded (dev 59 → 60). |
| `1787448000000_reports-center` | 7 | `report_exports` (metadata only: requested reports and filters, status, counts, size; cleared by the QA reset) and `report_saved_configs` (ids, filters, format; archived, never deleted; cleared by the reset). Both have RLS and runtime SELECT/INSERT/UPDATE. Permissions `report_center.audit`, `users.export`, `cms.audit.export` (CEO, IT Manager), `gate_pass.export` (Admin, Site Manager), `driver.export`/`vehicle.export` (Admin, CEO, Site Manager), `material_catalog.export` (Admin, CEO, Site Manager, Team Lead); audit action `REPORT_EXPORTED`. Verified clean (test runs) and upgraded (dev 58 → 59). |
| `1787447000000_notifications-actions-announcements` | 6 | Outbox channel check adds `PUSH`; feed indexes `notification_outbox_user_feed` and `notification_outbox_role_feed`. New tables: `notification_reads`, `notification_preferences`, `push_subscriptions` (https endpoints, unique) and `job_runs` (cleared by the QA reset); `notification_defaults` (preserved); `announcements` (cleared). All have RLS and runtime SELECT/INSERT/UPDATE (plus DELETE where the reset needs it) via provisioning. Permissions `notifications.manage` (CEO, IT Manager), `announcements.company.publish` (CEO, HR, UM), `announcements.technical.publish` (CEO, IT Manager); audit actions `NOTIFICATION_DEFAULTS_CHANGED`, `NOTIFICATION_RETRIED`, `ANNOUNCEMENT_CHANGED`, `JOB_RUN_TRIGGERED` (reserved). Verified clean (test runs) and upgraded (dev 57 → 58). |
| `1787446000000_dashboards-and-insights` | 5 | `dashboard_preferences` (per user, cascades with the user, cleared by the reset), `dashboard_settings` (single row, preserved), `staffing_thresholds` (preserved, advisory), `rotation_enrollments.progress_units/progress_as_of`; 6 permissions; audit actions `DASHBOARD_SETTINGS_CHANGED`, `STAFFING_THRESHOLD_CHANGED`. All three tables have RLS and runtime SELECT/INSERT/UPDATE. Verified clean (test runs) and upgraded (dev 56 → 57). |
| `1787445000000_entitlements-foundation` | 4 | 10 new tables, all with RLS and runtime SELECT/INSERT/UPDATE via provisioning: rotation/leave rule versions, rotation enrollments, entitlement lots/allocations/adjustments, request messages/attachments, event cursors, reminder settings. Ledger rows are delete-protected by triggers, and lots are amount/date-immutable. `leave_requests` gains kind/stage/reviewer/revision etc. Status widened to `varchar(24)`, with new states INFO_REQUESTED and CANCELLATION_REQUESTED; legacy rows get `duration_units`. 17 permissions plus audit actions. Policies, versions and settings are preserved by the QA reset; ledger and requests are cleared. Verified clean (every test run) and upgraded (dev 55 → 56; schema diffed against a scratch DB). |
| `1787438000000_schema-state-search-path` | 0 | `ALTER FUNCTION … SET search_path`; metadata only, safe online, needs `db:release` |
| `1787442000000_privileged-security` | 2E | `user_mfa` (sealed secret, last step, recovery-code digests; runtime full DML; the CEO's row survives the QA reset), `password_recovery_tokens` (digest, 60-min max 24 h, single use; runtime SELECT/INSERT/UPDATE; cleared by the reset); `security.recovery.initiate`/`security.mfa.manage` (CEO, IT Manager); MFA/recovery/step-up audit actions. |
| `1787441000000_it-manager-authority` | 2D | `IT_MANAGER` system role + admin-only grants; `it_authority.request` (CEO, HR) and `it_authority.approve` (CEO); `it_authority_requests` (+RLS, runtime SELECT/INSERT/UPDATE via provisioning; cleared by the QA reset); IT_AUTHORITY_* audit actions. |
| `1787440000000_custom-roles` | 2C | `roles` gains description/is_system/field_audience/site_id/created_by/revision; system-role protection trigger; case-insensitive unique names; `roles.view` (CEO/HR/UM) and `roles.manage` (CEO); ROLE_* audit actions. No provisioning change (roles already runtime DML). Verified clean + upgraded (50 → 51). |
| `1787439000000_module-registry` | 2A | `module_states` table (+RLS, runtime SELECT/INSERT/UPDATE via provisioning), `modules.view`/`modules.manage` (CEO), audit action `MODULE_STATE_CHANGED` and the scope-snapshot trigger function extended. Verified on a clean DB (test suite) and an upgraded DB (dev cluster `db:release`). |


## Phase 9 independent continuation decisions

- Reuse the existing rotation policy for an audited integer approaching threshold
  (1–100% of eligible cycle remaining); historical 25% is the default, not an
  invented official policy. This display setting never alters earned balances.
- Preserve exact PostgreSQL timestamps in append-only event feed cursors. Date
  conversion must not introduce a non-advancing page on bulk finalization.
- Keep the attendance API's 1,000-entry ceiling; sequential UI batches checkpoint
  revision acknowledgements and retain unsaved work after partial failures.
- Share one complete-data recovery-point predicate across status, retention,
  notifications, Action Center and backup metadata report. A verified destination
  with complete data remains usable if another destination failed.
- Use a reviewed ExcelJS-scoped unzipper 0.12.5 override for the patched API;
  retain documented moderate trusted-pattern advisories rather than apply
  incompatible audit-suggested major downgrades.
- Diagnose export memory using bounded direct-service concurrency and explicit GC
  only in optional test harnesses. No production forced-GC/caching/queue was added.
- Restore drills revoke sessions and push, neutralize external jobs/connections
  and use fresh empty isolated targets. Production custody and switchovers remain
  separately approved. Local complete-data evidence is not live cloud evidence.

See PHASE9_SECURITY, PHASE9_PERFORMANCE and RELEASE_PLAN for reasoning,
measurements, compatibility and residual risks. No decision clears X-07.
