# ESDMS V2 — current status

_Update this file at every checkpoint. Keep it short._

| | |
|---|---|
| Active branch | `feature/esdms-v2-platform` (from `main` @ `03552e0`) |
| Completed | Phases 0–2 (`b8b6b4d` … `c3d3cc1`), Phase 2 security follow-up (`050e79c`), Phase 3 Attendance, Phase 4 Rotation & Leave (`abc46d2` …), Phase 4 follow-up (`2737cda`), Phase 5 Dashboards (`c54449d` … see `git log`), Phase 6 Notifications and Action Center (`ef4056e` …), Phase 7 Reports & Exports (`c583ce1` … see `git log`), Phase 8 Backup, Recovery and Scheduling (`17a9c16` … see `git log`) |
| In progress | Phase 9 independent audit and remediation. The clean baseline and completion register are in [PHASE9_AUDIT.md](PHASE9_AUDIT.md). |
| Push status | **Not pushed**: blocked by X-07 (Render settings unverified) |
| Last updated | 2026-12-11 (Phase 9) |

## Phase 9 current checkpoint

- Branch remains `feature/esdms-v2-platform`, last committed checkpoint
  `6f3a1ae` (implementation). No push, PR, merge or deployment. Original commits preserved.
- Independently verified baseline `cf29909`: 1,020 backend and 481 frontend
  tests. Latest complete backend rerun passed **1,032/1,032**, zero failures,
  skips or cancellations, in **461.74 s**. Private log
  `/tmp/esdms-phase9-backend-rerun.log`. The two preceding fixture failures
  were corrected without relaxing business assertions. Latest frontend remains
  **484/484**, lint and production build passed.
- Implemented and locally committed: navigation editing, attendance correction
  image evidence, three procurement reports (108 total), verified recovery-point
  safeguards, scheduler failure reporting, accessible palette, versioned safe
  notification wording and help drafts/publication/history/search.
- Official PDF template editing is implemented and under final visual review.
  Migration level 66 upgrades a synthetic level-60 database successfully.
  No new permissions. Existing scoped CMS capabilities and step-up apply.
- Latest frontend: 484/484 tests, lint and production build passed. Targeted
  backup, procurement, CMS and readiness backend checks: 47/47 passed.
- Browser Chrome sweep: 125 route/role observations, 30 responsive observations
  at 320/390/768/1280/1440px, no page exceptions or document overflow. No API
  entries in service-worker cache. Demand new→edit crash and dashboard narrow
  layout corrected. Physical devices, Safari and native Excel remain unverified.
- Performance harness independently ran 100/500/2,000 employees. At 2,000,
  five-report ZIP took 1.80 s and combined workbook 1.75 s. Observed RSS reached
  631 MB. Detailed evidence still needs a permanent benchmark report.
- Committed security fixes pass targeted tests: previous purchase prices now
  respect department scope, backup SELECT grants no longer include the cluster
  reader role, restore rejects URL overrides and incomplete packages, restored
  sessions and push subscriptions are revoked, existing credentials preserved.
- Intermediate isolated restore: 113 tables, 920 rows, 2/2 files, 0.99 s.
  Expanded official-document and restored authorization checks remain.
- Exact next actions: finish synthetic expanded recovery at source port 55435
  and empty dedicated restore port 55436, visually recheck PDFs, complete source/lifecycle/security review
  and permanent release/handover documents. Source QA identity and private
  environment are recorded under `~/.esdms-pg/phase9.jipMOr5e/`.
- X-07, X-08, X-04, X-03, T-03, T-05, T-06, verified recovery delivery,
  privileged MFA rollout and official policy decisions remain open.
  Phase 9 local completion and production readiness are both **in progress**.

## Phase 2A/2B results (module registry and lifecycle)

- **Registry:** 16 implemented modules (5 of them protected platform
  components) and 6 planned ones, each with a code-defined manifest. See
  `MODULE_REGISTRY.md` and V2-ADR-005.
- **Migration** `1787439000000_module-registry`:
  - `module_states` table, `modules.view`/`modules.manage` (granted to CEO),
    audit action `MODULE_STATE_CHANGED`.
  - Wired into provisioning, the runtime access contract, readiness and the
    reset tool.
  - Verified on a clean database (test suite) and on an upgraded one
    (49 → 50).
- **Server enforcement** on all 32 business mounts, immediate for existing
  sessions. Site rows are enforced too, and background jobs pause while a
  module is unavailable.
- **Client:** navigation hides unavailable modules and labels read-only ones;
  module pages explain why they're unavailable.
- **Module Management UI** in System Administration: draft a change, review
  its impact, give a reason, confirm.
- **Tests:**
  - Backend: `module-lifecycle.test.js` (9) and
    `xlsx-parser-reachability.test.js` (2).
  - Frontend: `modules.test.jsx` (4) and `ModuleManagementPanel.test.jsx` (2).
- **Browser (Chrome, 500px, production preview):**
  - The update notice reloaded into the new build.
  - Fleet alone → read-only was blocked with an explanation.
  - Fleet + Gate Pass → read-only was applied with a reason.
  - Drivers showed the read-only notice, and Add Driver was refused with a
    clear message.
  - Re-enabling worked, and all four changes appear in the audit history.

## Phase 2C results (dynamic roles)

- **Migration** `1787440000000_custom-roles`: the 8 existing roles become
  protected read-only system roles, plus field audience, site ownership and
  audit actions. Verified on a clean database and an upgraded one (50 → 51).
- **Roles & Permissions** area in System Administration:
  - list, search, templates, duplicate, archive/restore;
  - grouped and searchable checklist with "select all I can grant", where
    non-grantable and protected permissions show their reason;
  - people with the role, effective preview (DENY shown), history.
- **Ceilings** reuse `canDelegatePermissions`. `roles.manage` is reserved and
  CEO-delegated; `roles.view` goes to CEO, HR and UM. Defaults widen nobody.
- **Field visibility** now follows `field_audience` instead of the HR/UM
  role names, with an exact mapping for existing roles.
- **Tests:** backend 912/912 (`custom-roles.test.js`: 7); frontend 436/436
  (`RolesPanel.test.jsx`: 2).
- **Browser (Chrome, 500px):** created "Admin Lead" from its template. It
  appeared in the list with an audit entry.

## Phase 2D results (IT Manager authority)

- **Migration** `1787441000000_it-manager-authority`: a protected
  administration-only `IT_MANAGER` role, the request/approve permissions,
  and the `it_authority_requests` table, wired into provisioning, readiness
  and the reset tool.
- **Workflow:** HR requests and the CEO approves, rejects or revokes.
  Nobody acts on their own account. Each grant signs out the target's
  sessions. Everything is audited.
- **Bootstrap:** the one-time script `npm run user:bootstrap-it-manager`.
- **Authority:** the IT Manager administers company-wide through
  `hasCompanyWideAdministration()`. It gets no business data, and it can't
  touch the CEO, other IT Managers or IT authority itself. Its delegation
  breadth is open decision P-15.
- **Tests:** backend 916/916 (`it-authority.test.js`: 4); frontend 438/438
  (`ItAuthorityPanel.test.jsx`: 2).
- **Browser (500px):** request → approve → listed as the current IT
  Manager.

## Phase 2E results (MFA, step-up, recovery)

- **Migration** `1787442000000_privileged-security`: tables `user_mfa` and
  `password_recovery_tokens`, plus the recovery and MFA-reset permissions
  (CEO, IT Manager).
- **TOTP MFA:** standard library only, RFC vectors verified. Secrets are
  sealed with `SECURITY_MASTER_KEY`; replay-protected; 10 single-use
  recovery codes.
- **Sign-in:** MFA accounts get a challenge, then a session after the code.
- **Step-up:** guards modules, roles, IT authority, recovery and MFA resets.
  The client prompts and retries once.
- **Recovery:** the owner sets their own password through a single-use link
  delivered in the URL fragment. An MFA owner's own code is required.
  CEO/IT accounts are recoverable in the app only with MFA. Sessions are
  revoked, notices sent, everything audited and rate-limited.
- **Bug caught in the browser and fixed:** the step-up dialog stole focus
  because of an unstable `onClose`. A regression test now covers it.
- **Tests:** `privileged-security.test.js` (6), `security.test.jsx` (4).
  See the 2E commit for the full-suite numbers.
- **Browser:** MFA enrollment (QR, recovery codes); step-up prompt with
  password + code, then the module change retried; two-step sign-in;
  `/recover` invalid link.

## Phase 8 results (Backup, Recovery and Scheduling), details in `BACKUP.md`

- **Migration** `1787449000000_backup-recovery-scheduling` (level 60).
  Schedules are created off.
- **8A–8E:** read-only `esdms_backup` identity held only by the worker;
  one-snapshot database dump with every referenced private file; missing
  files make a backup PARTIAL; encrypted packages whose keys the server
  never holds.
- **8F:** local, Dropbox, Google Drive and OneDrive destinations.
  **Mock-tested only**; no real account connected.
- **8G:** durable, timezone-aware schedules with atomic claims, retries
  and alerts; signed tick endpoint (404 without `JOB_RUNNER_TOKEN`).
  **No external scheduler configured** (X-04).
- **8H:** Backup & Recovery area for CEO and IT Manager.
- **8I:** scoped archive identity (T-06), allowlisted permissions only.
- **8J:** verification at each destination, retention that keeps the
  newest verified points and never touches non-ESDMS files.
- **8K/8L:** CLI-only restore into an isolated database; a real drill on
  the dev and restore clusters: backup 1.24 s, restore 1.03 s, 120/120
  files, logins, permissions and DENY intact, eight negative cases refused
  (BACKUP.md §13).
- **8M:** backup notices and Action Center items; dev-only VAPID keys
  (outside the repository); push verified at protocol level against a
  local stand-in. **Not verified:** a real browser opt-in or real devices.
- **8N:** backend 1020/1020, frontend 481/481, lint, build; browser
  at 390/768/1280/1440 (IT Manager allowed; HR, Upper Management and
  employee denied). The CEO dev account needs a two-step code, so CEO
  access was checked by automated tests only.
- **Not done:** production keys and custodians (X-08), the external
  scheduler (X-04), real cloud accounts (X-03), visual Excel review
  (T-05; samples prepared). Procurement pricing-revision,
  previous-price and carry-forward reports are now Phase 9 (R14.1–R14.3).

## Phase 7 results (Reports & Exports), details in `REPORTS.md`

- **Phase 6 follow-up:** gate pass notices now go only to people who can
  still open the pass; notices about records a reader lost access to show
  only their title (history kept).
- **Migration** `1787448000000_reports-center` (level 59).
- **7A inventory** of every existing export (REPORTS.md §1).
- **7B/7D:** 105 module-owned report providers, validated at start-up;
  shared filters with company-timezone presets; unknown filters and
  unbounded periods refused.
- **7C:** `/reports` with categories, My reports, declared filters, preview,
  history and saved selections.
- **7E:** one professional layout for every report (typed cells, frozen
  panes, filters, print setup, legends, About sheet). Monthly register
  rebuilt from the roster. New gate pass, fleet, catalogue,
  administration, audit, notification, leave, rotation, insights and
  self-service reports.
- **7F:** combined workbook and ZIP with a checksummed manifest; all or
  nothing.
- **7G:** metadata-only history, re-run under current permissions, saved
  selections, `REPORT_EXPORTED` audit.
- **7H:** heaviest synthetic export 1.4 s; limits enforced; no queue needed.
- **7I:** archive contract documented (explicit service actor, ZIP
  manifest).
- **7J:** backend 1010/1010, frontend 478/478, lint, build, browser (HR,
  employee, IT Manager at 4 widths).
- **Not done:** visual review in Microsoft Excel (T-05). Procurement pricing
  revision, previous-price comparison and carry-forward reports are
  deferred.

## Phase 6 results (Notifications and Action Center), details in `NOTIFICATIONS.md`

- **Migration** `1787447000000_notifications-actions-announcements` (level 58).
- **6B registry:** 48 events across 9 modules (title, whitelisted summary,
  in-app link, category, priority, mandatory, channels). The feed no longer
  returns raw payloads.
- **6C center:** paged feed with filters, per-user read state, server unread
  count in the bell, `/notifications`. Reading never changes a record.
- **6D/6E coverage:** gate pass submitted/approved-to-requester/rejected/
  overdue, demand initial decision, document expiry, announcements.
- **6F/6G Action Center:** 17 providers built on each module's own
  services; `/actions` with filters, search, sort and paging. The homepage
  attention panel is the same summary.
- **6H preferences:** per user and company defaults; mandatory events
  can't be switched off.
- **6I push:** opt-in Web Push with device management and release on sign-out.
  **No VAPID keys configured: not verified on any real device (T-03).**
- **6J jobs:** registry, locked runner, `job_runs`, CLI and token-protected
  endpoint (disabled until `JOB_RUNNER_TOKEN`, T-04). Three timers became one.
  **No production schedule (Phase 8).**
- **6K announcements** and **6L Notification Management** (`/cms/notifications`;
  templates deferred, uncertain deliveries never resent).
- **6M:** backend 997/997, frontend 474/474, lint, build. T-01 measured
  (NOTIFICATIONS.md §11). Browser: all 8 roles at 4 widths (`TESTING.md`).
- **Found and fixed in 6M:** the attention count added issue kinds instead of
  people; publishers were notified of their own announcements; a timing flake
  in the Phase 2E MFA replay test; concurrent queries on one transaction
  client in the delivery policy; attendance links that opened today instead
  of the missing day; an invented time on attendance actions.

## Phase 5 results (Dashboards), details in `DASHBOARDS.md`

- **Phase 4 follow-up:** lifecycle tests found 3 defects, all fixed:
  - a backdated policy switch reversed earned days;
  - approving a change after the original had started could double-charge;
  - progress was misleading while accrual was paused.
- **Migration** `1787446000000_dashboards-and-insights` (level 57).
- **5A homepage:** for everyone, composed by the server's widget registry
  (permissions, DENY, employee link, module state). Quick actions,
  attention counts, and failure-isolated lazy widgets.
- **5B/5C Workforce Overview:**
  - an exclusive per-employee classification with definitions, and
    drill-downs without reasons;
  - leave, rotation and attendance sections;
  - accessible charts with no library.
- **5D Calendar:** month/week grids, phone agenda, department staffing,
  employee timeline, and advisory thresholds with a warning in Leave Review.
- **5E My Workspace** and **5F Admin Lead workspace:** homepage widgets.
- **5G Setup exceptions:** each issue links to the existing workflow.
- **5H Personalization:** hide/reorder optional widgets and a default
  period; app-wide settings for IT Manager and CEO.
- **5I Contextual exports and attention counters:** the counters are Phase 6
  preparation.
- **5J:** backend 986/986, frontend 468/468, lint, build, browser for 6
  roles at 4 widths plus module on/off checks. See `TESTING.md`.
- **Not pushed** (X-07). Query plans at realistic size (T-01) and real
  devices (T-02) are open.

## Phase 4 results (Rotation & Leave), details in `ENTITLEMENTS.md`

- **4A design:** `ENTITLEMENTS.md` and V2-ADR-011. Existing tables are
  extended; nothing is replaced.
- **Migration** `1787445000000_entitlements-foundation` (level 56):
  - 10 new tables (rule versions, enrollments, ledger, conversation,
    cursors, settings);
  - request extensions and 17 permissions;
  - wired into provisioning, the runtime contract, readiness and the reset
    tool.
- **4B rotation policies:**
  - versioned, never backdated;
  - per-category credits, expiry, cap;
  - live preview and a simulator;
  - no policy seeded.
- **4C accrual:**
  - only once a policy is assigned **and** the opening balance is confirmed;
  - deterministic and idempotent from finalized attendance;
  - while Attendance is off, events stay pending and are reconciled later;
  - corrections reverse unused entitlement or flag used entitlement for HR;
  - expiry is enforced at read time.
- **Opening balances:** manual entry or Excel import (preview, row
  validation, duplicates, atomic apply). The legacy ledger is preserved and
  flagged.
- **4D leave rules:**
  - versioned categories (allowance, basis, working/calendar days, holidays,
    half days, paid, reason/document, employment types, carry-forward,
    expiry);
  - allocation preview/apply;
  - adjustments.
- **4E–4H requests:**
  - one state machine for leave and rotation;
  - attachments, withdrawal, cancellation (past days stay used), amendment;
  - HR queue;
  - clarification and response;
  - transfer to an eligible UM, then decide or return;
  - conversation with protected internal notes;
  - concurrency-safe approval with reservation.
- **4I dashboards:** My Workforce Leave and Rotation tabs show real balances
  only, with setup-pending states; HR balance and reconciliation workspaces.
- **4J notifications:** all requested events, idempotent, with no reasons in
  payloads; expiry 30/7/1 (configurable), upcoming absence and expected
  return. These are in-process jobs; the external scheduler is Phase 8.
- **4K reports:** 7 rotation and 8 leave Excel reports, registered for Phase
  7. Scoped, audited, injection-safe, and never containing reasons.
- **4L:** backend 971/971, frontend 458/458, lint, build; browser flow
  employee → HR → UM → employee. See `TESTING.md`.
- **Not pushed** (X-07). Company Mail (Outlook/365) is recorded as Phase 10
  and not started.

## Phase 3 results (Attendance), details in `ATTENDANCE.md`

- **Phase 2 follow-up** (`050e79c`, V2-ADR-009):
  - Confidential business-data authority is now separate from IT
    administration, which closes the proxy-account route.
  - CEO-delegated role management for HR/UM is verified.
  - The mandatory MFA policy is built but off (`MFA_REQUIRED_ROLES`); sign-in
    can't be locked out.
  - Per-account rate limit on the second sign-in step.
- **3A schema:** migration `1787444000000_attendance-foundation`, nine
  tables. Nobody is enrolled automatically; all policy starts unset/off.
- **3B permissions:** 13 `attendance.*` permissions. The Admin Lead template
  covers attendance only.
- **3C daily sheet:** checklist UI, explicit bulk marking, drafts with safe
  retry, review & finalize.
- **3D lifecycle and corrections:** idempotent finalize, employee corrections,
  reasoned amendments with history, optional correction window, an event
  feed for Rotation.
- **3E My Attendance:** calendar, day details, corrections from a chosen
  date.
- **3F overview:** KPIs, by department, monthly trend, missing submissions.
- **3G reports:** 7 Excel reports with branding, frozen panes, filters,
  colours, totals, summary and legend sheets; injection-safe and audited.
- **3H notifications:** correction requested/decided, amendments, optional
  finalize notices, opt-in idempotent missing-sheet reminders. Module
  lifecycle and independence are verified.

## Phase 2F/2G results

- **System Overview** (IT dashboard), with real values only. Backups are
  reported as not implemented, and storage connectivity is labelled as not
  verified.
- **Maintenance notice:** migration `1787443000000_maintenance-notice`. It's
  shown in the app shell and on sign-in.
- **IT Administration Center areas** (in the existing System
  Administration): Overview, Organization, Users & Access, Roles &
  Permissions, IT Manager Authority, Password Recovery & MFA, Permission
  Catalog, Workforce Configuration, Branding, Application Content (including
  the maintenance notice), Integrations, Module Management, Audit Center,
  System. Personal **Security** settings live at `/security`.
- **Deferred, with no fake controls:** theme colours, navigation ordering,
  notification and PDF template editors, a help-content editor. Module
  visibility is already handled by Module Management.
- **2G:** verification matrix in `TESTING.md`. Every required check maps to
  a passing test or a browser check.

## Baseline follow-up

- **unzipper:** it's loaded at exceljs import but never exercised, because
  XLSX import uses the in-memory JSZip path. A guard test enforces that
  (V2-ADR-003).
- **Isolated clusters are unchanged.** The shared Homebrew cluster was not
  touched in Phase 2.

## Blockers

1. **Push (X-07).** I couldn't verify the Render settings: no Render CLI or
   API credentials here, and dashboard.render.com shows an error page in the
   automated browser. Per the owner's instruction, nothing is pushed until
   someone confirms that:
   - each ESDMS Render service auto-deploys only from `main`;
   - PR previews are off;
   - the Blueprint has no preview environments.
2. **Repository is public (X-02).** Recommendation below.

## Making the repository private (recommendation; not done)

1. **Before switching,** list everything that reads the repo anonymously:
   Render services (Render's GitHub App keeps working on private repos once
   it's granted access), any `git clone https://github.com/...` in scripts or
   servers, and badges or links.
2. **Grant access first.** In Render → Account → GitHub, make sure the Render
   GitHub App is installed on `ryvostudios` with access to `ESDMS`, then
   switch: GitHub → Settings → General → Danger Zone → Change visibility →
   Private.
3. **Re-verify** a manual Render deploy of `main` (or a "Sync Blueprint").
   Forks of a public repo stay public after the switch, so check that none
   exist (`gh api repos/ryvostudios/ESDMS/forks`).
4. **Update access.** Add the developer accounts that need it
   (`ashar-codes`) as collaborators with the least role that works. Enable
   branch protection on `main`: require a PR, CI green, and no force-push.
5. **GitHub Actions minutes:** private repos use the account's quota. CI is
   about 10 minutes per run.

## Exact next action

Continue local Phase 9 in the existing checkout. Review the latest regression
results, then work through the unresolved CMS requirements and the remaining
verification checkpoints in the audit register. X-07, X-08, X-04, X-03,
T-02, T-03, T-05, T-06 and company policy decisions are tracked in
[OPEN_DECISIONS.md](OPEN_DECISIONS.md). Company Mail, Outlook Calendar and
the OneDrive/SharePoint workspace retain their separate roadmap phases.

## Phase 9 continuation pointers

- Latest code commits `f67f1fa` (PDF templates), `a2e49bf` (scope/recovery),
  `6f3a1ae` (browser corrections and date-stable concurrency fixture).
- [Component guide](COMPONENT_DEVELOPMENT.md) and
  [benchmark checkpoint](PHASE9_PERFORMANCE.md) now preserve integration steps
  and measured resource limits. Source/lifecycle audit remains incomplete.
- Isolated QA server remains on 127.0.0.1:55439 with runtime identity, no
  job runner started. Never substitute shared PostgreSQL or production URLs.
- The existing source backup identity had a password from prior baseline
  tests. Provisioning preserved it. A separate randomly named synthetic backup
  login was created for the drill without replacing the existing credential.

- Restored HTTP checkpoint also passed health/readiness (200), sign-in and
  `/auth/me` for synthetic employee, HR, UM, IT and CEO. Employee directory
  returned 403 for employee/IT and 200 for HR/UM/CEO. Full scope/DENY checks
  remain pending. Synthetic issued IPO and DC PDFs generated on source after
  the first backup, so a new package and separate empty restore DB are needed
  for final official-document recovery acceptance.

- Newly confirmed actionable gap: P-24 approaching-eligibility is hardcoded to
  25% in overview service and page wording. Graphical audited configuration
  required by Phase 9 §47 remains to implement. Do not add migrations during
  an active full regression run. The last rerun has now finished.

## Latest execution status

The full backend run has completed successfully. No regression suite or audit
worker remains running. The isolated QA application remains listening at
127.0.0.1:55439 for further browser work. Its presence does not mean engineering
work continues in the background. Phase 9 remains incomplete. Resume with the
P-24 configuration gap, final PDF visual review and expanded recovery package,
then complete the remaining independent source/security/lifecycle review and
release documentation.

## Active continuation — P-24 implementation

Migration 67 adds per-policy approaching percent and optimistic settings revision.
HR policy screen supports validated edits/default/history; dashboard and rotation
balance export share classification. Targeted backend 31/31 and frontend editor
1/1 passed. Source identity verified at port 55435/data directory and upgraded
66→67 via `db:release`, exit 0. Complete frontend 485/485, lint/build passed. Browser default/draft/history
interactions passed at 390/1440px. Five fresh synthetic PDFs generated; raster
inspection in progress.
Next: finish frontend checks, checkpoint, final PDF raster review, fresh expanded
package and new empty restore target. The QA server can be restarted through
private `~/.esdms-pg/phase9.jipMOr5e/qa-server.mjs`; it starts no job timers.
