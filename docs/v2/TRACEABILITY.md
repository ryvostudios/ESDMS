# Requirements traceability matrix

The latest independent classifications, acceptance gaps and remediation are in
[REQUIREMENTS_COMPLETION.md](REQUIREMENTS_COMPLETION.md). Rows below preserve
historical phase evidence; see CURRENT_STATUS.md for the latest verified revision.

Requirement IDs are the section numbers in [MASTER_SPEC.md](./MASTER_SPEC.md).

**Status values:**
- **Done:** implemented, tested and committed.
- **Partial:** some of it is implemented; the gap is stated.
- **Existing:** already present before V2; reuse it.
- **Open:** not started.
- **Blocked:** an external or company decision is required (see [OPEN_DECISIONS.md](./OPEN_DECISIONS.md)).

Update a row whenever its status changes, and give the evidence (test file,
commit or doc).

## §3 Component architecture

| ID | Requirement | Phase | Status | Evidence / existing basis |
|---|---|---|---|---|
| R3.1 | Modular monolith; module owns routes/services/repos/UI/tests | all | Existing | `backend/src/modules/*`, `frontend/src/modules/*` |
| R3a | Attendance as an independent registered module (manifest, gate, read interfaces, lifecycle, independence) | 3 | Done | `attendance.module.js`, `ATTENDANCE.md`; lifecycle/independence test in `attendance.test.js` |
| R7.6 | Attendance notifications (correction requested/decided, amendments, finalized, missing sheets) | 3H | Done (per-user preferences: Phase 6) | `shared/notifications/notify.js` (moved from `attendance.notify.js` in Phase 4), `attendance.jobs.js`; `attendance-reports.test.js` |
| R7.7 | Rotation integration contract | 3 | Done | `attendance.read-model.js` (finalized facts + event feed) |
| R3.2 | Central code-defined module registry (id, name, category, status, deps, permissions, nav, widgets, config, reports, events, site availability) | 2A | Done (widgets: field reserved for Phase 5) | `*.module.js` manifests, `shared/modules/module-registry.js`, MODULE_REGISTRY.md; registry test in `module-lifecycle.test.js` |
| R3.3 | Lifecycle states: enabled / read-only / disabled / maintenance / not implemented | 2B | Done | `module_states`, `module-gate.js`; `module-lifecycle.test.js` |
| R3.4 | Backend enforcement of module state (API, jobs, notifications, reports, existing sessions) | 2B | Done | `moduleGate` on all 32 business mounts incl. `/reports/*`; site rows in `authenticate`; outbox `claimBatch` pause; per-request evaluation. In-app notification feed stays readable (links land on the guarded page) |
| R3.5 | Dependency-aware transitions; no silent cascade; outstanding-operation rules for the procurement chain | 2B | Done | `dependencyProblems`, batch plan/apply, `outstandingWork` blocks DISABLED (P-14 default) |
| R3.6 | Core modules (auth, authz, audit, module mgmt, recovery) can't be disabled | 2B | Done | `core: true` manifests; test refuses changes |
| R3.7 | Disabling never deletes data | 2B | Done | No delete path; re-enable test restores the same record |
| R3.8 | AGENTS.md + architecture docs make modularity permanent | 2A | Done | AGENTS.md §12, ARCHITECTURE §8 |

## §4 Phase 0

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R4.1 | Fetch/inspect GitHub state, clean tree, dedicated branch | Done | `feature/esdms-v2-platform` from `03552e0` |
| R4.2 | Preserve existing project and previous checkouts | Done | Old `~/Projects/esdms-*` checkouts untouched |
| R4.3 | Isolated SCRAM test cluster; no destructive tests on shared cluster | Done | `ops/local-postgres/cluster.sh`, runner guard, V2-ADR-001 |
| R4.4 | Explain 893/894; fully passing baseline without weakening test | Done | TESTING.md; `db-privilege-boundary.test.js` unchanged |
| R4.5 | db:release on disposable dev env; health + readiness | Done | dev cluster, readiness `ready` |
| R4.6 | Dependency advisories reviewed; narrow fixes | Done | V2-ADR-003 |
| R4.7 | search_path hygiene via forward-only migration | Done | `1787438000000_schema-state-search-path`, V2-ADR-002 |
| R4.8 | Correct outdated architecture/module docs | Done | ARCHITECTURE §13, MODULES §2/§6, README tree |
| R4.9 | GitHub CI | Done | `.github/workflows/ci.yml` (first run pending push) |
| R4.10 | Verify GitHub write permission | Done (blocker found) | X-01 |
| R4.11 | Visibility + sensitive content review | Done | X-02; no secrets found in tracked files or history |
| R4.12 | unzipper reachability through XLSX import | Done | V2-ADR-003 (revised), `test/xlsx-parser-reachability.test.js` |

## §5 Phase 1 — PWA

| ID | Requirement | Status | Existing basis |
|---|---|---|---|
| R5.1 | Install ESDMS button: login, sidebar, mobile nav, profile menu, help | Done | `shared/pwa/InstallButton.jsx` in LoginPage, Sidebar (footer), MobileNav (below header), TopBar user area (there is no separate profile menu; hidden <640px where the drawer carries it), `/help` page + nav item |
| R5.2 | Native prompt when available; accurate per-platform instructions otherwise (Win/macOS Chromium, Android, iOS/iPadOS, macOS Safari) | Done | `pwa-state.js` (`beforeinstallprompt` captured before first render), `install-instructions.js`; `InstallButton.test.jsx`, `pwa-state.test.js` (UA matrix) |
| R5.3 | Standalone detection; no repeated prompting; no fake success | Done | `display-mode: standalone` / `navigator.standalone`; accepted ⇒ "Installing…" until `appinstalled`; never auto-prompts |
| R5.4 | Icons + CMS branding | Existing | Manifest icons + CMS `company.app_icon` dynamic manifest (`web-branding.js`) |
| R5.5 | Offline indicator; update notification | Done | `AppStatusBanner.jsx`; SW `registerType: 'prompt'` + `register-sw.js` |
| R5.6 | No private/API/auth caching | Existing, re-verified | Browser check: precache holds 12 shell assets, 0 `/api/` entries |
| R5.7 | Real-browser verification | Partial | Chrome (desktop, production preview): login install → Chrome instructions dialog; sign-in; help page; 390px mobile drawer + offline banner. Native prompt path, iOS/Android/Safari verified by unit tests only — needs device QA |

## §6 Phase 2 — IT Administration

| ID | Requirement | Status | Existing basis |
|---|---|---|---|
| R6.1 | Protected IT Manager authority; bootstrap + approval; no self-promotion; designation ≠ authority | 2D | Done | `it-authority.service.js`, `bootstrap-it-manager.js`, `ItAuthorityPanel.jsx`; `it-authority.test.js` (4), `ItAuthorityPanel.test.jsx` (2) |
| R6.2 | Privileged password recovery (step-up, MFA, reason, expiring token, forced change, session revocation, owner notice, audit, rate limit) | 2E | Done (manual link delivery is interim; verified email channel pending X-05) | `security.service.js`, `require-step-up.js`, `totp.js`, `StepUpProvider`, `SecuritySettingsPage`, `RecoverPage`, `RecoveryAdminPanel`; `privileged-security.test.js` (6), `security.test.jsx` (4); browser: enroll, step-up, MFA sign-in, recover page |
| R6.2a | Mandatory MFA for CEO/IT Manager | 2E/follow-up | Built, not enforced | `mfa-policy.js`, `MFA_REQUIRED_ROLES`; no-lockout test in `phase2-followup.test.js`; enforcement awaits P-16 |
| R6.3 | Dynamic custom roles + graphical editor + delegation ceilings + DENY precedence | 2C | Done | `roles.service.js`, `RolesPanel.jsx`, `custom-roles.test.js` (7), `RolesPanel.test.jsx` (2): templates, duplication, archival, assigned users, history, preview, grouped/searchable catalog with grantable/protected reasons |
| R6.3b | IT delegation can't reach protected or confidential authority (incl. proxy accounts); CEO-delegated HR/UM role management | follow-up | Done | V2-ADR-009; `phase2-followup.test.js` |
| R6.3a | Review hardcoded role checks → capability checks | 2C | Done | Field-visibility checks → `field_audience`; company-wide/CEO-protection checks kept as documented invariants (V2-ADR-006) |
| R6.4 | Module Management UI | 2B/2F | Done (step-up auth pending 2E) | `ModuleManagementPanel.jsx` (+ test); browser-verified at 500px |
| R6.5 | Structured CMS extensions | 2F/9B | Implemented and independently verified locally | Controlled theme, navigation, notification/PDF templates and versioned Help completed in Phase 9; maintenance notice, content and integrations preserved |
| R6.5a | Supported theme colour editing | 9B | Implemented and independently verified locally | `theme.service.js`, `ThemeEditor.jsx`; controlled palette, contrast, defaults and audit |
| R6.5b | Navigation order, grouping, labels, optional visibility, preview and audit | 9B | Implemented and independently verified locally | `navigation.service.js`, `NavigationEditor.jsx`, `cms.test.js`, `NavList.test.jsx`; final Chrome inventory/controls passed; CURRENT_STATUS.md |
| R6.5c | Notification template editor | 9B | Implemented and independently verified locally | `notification-templates.service.js`; approved variables, append-only revisions, synthetic preview, mandatory wording protected |
| R6.5d | Supported PDF template editing | 9B | Implemented, all-page raster/QR verification passed; PHASE9_PDF_REVIEW.md | `document-templates.service.js`; 5 current issuers, synthetic previews, canonical fields retained |
| R6.5e | Help content editor | 9B | Implemented and independently verified locally | `help.service.js`; audience/module scoped publication, drafts, archival and history |
| R6.6 | IT dashboard with genuine status values | 2F | Done | System Overview (`overview.service.js`, `OverviewPanel.jsx`): readiness, migration, revision, storage (unverified, said so), job queue, module counts, privileged MFA coverage, security events, warnings; backup metadata and complete-data recovery classification; `cms-overview.test.js` (2), `OverviewPanel.test.jsx` |

## §7 Phase 3 — Attendance

| ID | Requirement | Status | Existing basis |
|---|---|---|---|
| R7.1 | Admin Lead role template; site-scoped marking | 3B | Done | `role-templates.js` (attendance only, nothing confidential); `assertActAtSite`; `attendance.test.js` |
| R7.2 | Daily checklist UI (filters, bulk, draft/submit, completion) | 3C | Done | `AttendanceSheetPage.jsx` (search/department/status filters, one-tap statuses, explicit 'mark remaining present', remarks, draft, review & finalize, progress, unsaved-change guard, pagination); `attendance.test.jsx` |
| R7.3 | Status catalogue linked to leave types; scheduled vs actual; discrepancies flagged | 3A/3C | Done (planned rotation pending Phase 4 data) | `attendance_statuses` categories + leave_type link; planned leave via the Leave read model; flags |
| R7.4 | Employment dates, site assignment, transfers | 3A | Done | `workforce.read-model.js` (joining, separation from history, temporary + effective-dated assignments); unique (employee, date) |
| R7.5 | History, registers, calendars, corrections, locking, exports, concurrency | 3D–3G | Implemented including private correction evidence (Phase 9) | corrections/amendments, correction window, My Attendance calendar, overview, private correction evidence, 7 Excel reports; concurrency tests |

## §8 Phase 4 — Rotation & leave

Design: `ENTITLEMENTS.md`, V2-ADR-011. Company figures stay open (P-01–P-06, P-19–P-23).

| ID | Requirement | Phase | Status | Existing basis |
|---|---|---|---|---|
| R8.1 | Configurable, versioned rotation policies; preview; simulator; assignment | 4B | Done (proportional accrual refused until P-03) | `rotation_policy_versions` (never backdated), `rotation.policy.js`, `RotationAdminPage.jsx`; `rotation-entitlements.test.js` |
| R8.2 | Entitlement lots (earned/expiry/source/policy version/remaining/consumption/adjustments); soonest-expiry-first; expiry without a scheduler; idempotent attendance accrual and correction reconciliation | 4C | Done | `shared/entitlements/ledger.js`, `rotation.accrual.js` (feed + pending subjects); `rotation-entitlements.test.js` |
| R8.2a | Opening balances (manual + Excel import with preview/duplicates), legacy ledger preserved and flagged | 4C/§6 | Done | `recordOpeningLots`, `opening-import.js`; `employee_rotation_ledger` untouched |
| R8.3 | Configurable leave categories (allowance, basis, day counting, holidays, half days, paid, reason/document, employment types, carry-forward, expiry, archive) | 4D | Done (pro-rating for mid-year joiners: P-21) | `leave_type_versions`, `leave.policy.js`, `LeaveAdminPage.jsx` |
| R8.3a | Allocation, reservations, approval-time revalidation, no overlap/overspend/negative | 4D/§8 | Done | `allocate`, `approve`; concurrency tests in `leave-requests.test.js` |
| R8.4 | Employee leave and rotation requests: form, preview, attachments, history, withdraw, cancellation, amendment | 4E | Done | `MyLeaveTab.jsx`, `leave-requests.service.js` |
| R8.5 | HR workspace: queue, filters, approve/reject (optional reasons), clarification, internal notes | 4F | Done | `LeaveReviewPage.jsx` |
| R8.6 | Transfer to a specific eligible UM; UM decide/clarify/return; HR oversight; no conflicting decisions | 4G | Done | `transfer`, `returnToHr`, `assertDecider` |
| R8.7 | Request conversation with protected internal notes and attachments | 4H | Done | `leave_request_messages`/`_attachments` (append-only), SQL-level visibility filter |
| R8.8 | Employee entitlement dashboard (rotation + leave) | 4I | Done | `MyRotationTab.jsx`, `MyLeaveTab.jsx` |
| R8.9 | HR entitlement management (balances, adjustments, reconciliation, history) | §14 | Done | Rotation Employees tab; Leave Balances tab |
| R8.10 | Notifications (submitted … expected return), idempotent, no private reasons, configurable expiry thresholds | 4J | Done (durable scheduler built in Phase 8; production runner not configured, X-04; preferences: Phase 6) | `shared/notifications/notify.js`, `shared/entitlements/reminders.js`, `leave.jobs.js` |
| R8.11 | Leave and rotation Excel reports, registered for Phase 7 | 4K | Done | `rotation-reports.service.js` (7), `leave-reports.service.js` (8), `shared/reports/workbook.js` |
| R8.12 | Attachments on attendance correction requests | 9C | Implemented; targeted API verification | `attendance-evidence.service.js`, `CorrectionEvidence.jsx`, `attendance.test.js`; synthetic browser and expanded restore pending |

## §9–§12

| ID | Requirement | Phase | Status | Existing basis |
|---|---|---|---|---|
| R9.1 | HR/UM workforce dashboard (real data, accessible charts) | 5 | Done | `workforce-insights/overview.service.js`, `WorkforceOverviewPage.jsx`, `shared/components/charts`; `dashboards.test.js` |
| R9.2 | Workforce calendar + staffing warnings (P-09) | 5 | Done (advisory only) | `calendar.service.js`, `WorkforceCalendarPage.jsx`, `staffing_thresholds`, Leave Review warning |
| R9.3 | My Workforce self-service / My Workspace | 5 | Done | Homepage employee widgets (attendance, leave, rotation, records, personal reports) + My Workforce tabs |
| R9.4 | Role-aware homepage and module widget registry | 5 | Done | `shared/dashboard/*`, manifests' `dashboard`, `core/dashboard/*`, `HomePage.jsx` |
| R9.5 | Admin Lead workspace | 5 | Done | `attendance.sheet-today` widget |
| R9.6 | HR setup and exceptions | 5 | Done | `setup.service.js`, `WorkforceSetupPage.jsx` |
| R9.7 | Dashboard personalization + app-wide settings | 5 | Done (no page builder) | `dashboard_preferences`, `dashboard_settings`, Customize dialog, System Administration → Dashboards |
| R9.8 | Contextual dashboard exports | 5 | Done | Overview exports; insights summary/department reports; leave `expiring` |
| R9.9 | Query plans at realistic company size | 5–6 | Partly done (T-01): 2,000 employees / 300k notifications measured; no index justified | `test/perf/synthetic-load.perf.js`, NOTIFICATIONS.md §11 |
| R10.1 | Notification events + bell/unread/history/preferences | 6 | Done | `registry.js`, `<module>.notifications.js`, `notification-center.service.js`, `delivery-policy.js`, NotificationBell, `/notifications`, `/settings/notifications` |
| R10.1a | Web Push / PWA notifications, opt-in, device management | 6 | Done in code; **not verified on real devices or production (no VAPID keys)** | `push.service.js`, `public/push-handler.js`, `modules/notifications/push.js` |
| R10.1b | Company defaults and mandatory events | 6 | Done | `notification_defaults`, `preferences.service.js` |
| R10.2 | Action Center with module-registered action types | 6 | Done (22 providers; attention counts = Action Center summary) | `shared/actions/*`, `<module>.actions.js`, `/actions` |
| R10.3 | Coverage gaps (gate pass submit/approve/reject/overdue, demand initial decision, document expiry) | 6 | Done | NOTIFICATIONS.md §8 |
| R10.4 | Durable reminders and job runner; Phase 8 scheduler entry point | 6 | Done (durable schedules and signed tick: Phase 8; production runner not configured, X-04) | `shared/jobs/*`, `npm run jobs:run`, `POST /system/jobs/run` |
| R10.5 | Announcements (company, technical) | 6 | Done (department/role audience and editing: API only) | `announcements.service.js`, `/announcements`, dashboard widget |
| R10.6 | Notification Management admin area | 6 | Done (structured templates completed in Phase 9, R6.5c) | `notification-admin.service.js`, `/cms/notifications` |
| R10.7 | Email channel / digests | 10 | Open (not started; Company Mail is Phase 10) | Provider boundary documented |
| R11.1 | Reports & Exports Center with module-registered reports | 7 | Done (109 providers, discovery, filters, history, saved selections) | `shared/reports/*`, `<module>.reports.js`, `/reports`, REPORTS.md |
| R11.3 | Combined workbook and ZIP with manifest | 7 | Done | `center.service.js` |
| R11.4 | Self-service My Reports | 7 | Done (11 reports) | `*.reports.js` (`self: true`) |
| R11.5 | Administration and audit reports without secrets | 7 | Done | `users.reports.js`, `cms.reports.js`, `notifications.reports.js` |
| R11.6 | Export history, saved configurations, audit | 7 | Done (metadata only; re-run under current permissions) | `report_exports`, `report_saved_configs`, `REPORT_EXPORTED` |
| R11.7 | Management archive interface for Phase 8 | 7, 8 | Done (scoped archive identity, encrypted packages) | REPORTS.md §7, BACKUP.md §6 |
| R11.8 | Procurement pricing-revision, previous-price comparison and carry-forward reports | 9 | Implemented and tested with synthetic workflow records | REPORTS.md §6; native Excel pending |
| R11.2 | Excel quality + formula-injection protection + backend confidentiality + export audit | 7 | Done (shared layout, typed cells, legends, print setup; tested). Not opened in Microsoft Excel (see TESTING) | `workbook.js`, `excel-safety.js` |
| R12.1 | Management archive vs encrypted DR backup | 8 | Done | BACKUP.md §6, `backup-generator.js` |
| R12.2 | Durable scheduler (X-04) | 8 | Done locally; production runner not configured (X-04) | `shared/jobs/scheduler.js`, `job_schedules`, signed `/system/jobs/tick` |
| R12.3 | Integrity, encryption, retention, separate permissions | 8 | Done (tested locally) | `backup-crypto.js`, `backup.service.js` retention, `backup.*` permissions |
| R12.4 | Controlled recovery; isolated restore test | 8 | Done (local drill, BACKUP.md §13) | `scripts/backup-restore.js`, `backup-restore.js` |
| R12.5 | Dropbox / Google Drive / OneDrive destinations | 8 | Implemented, mock-tested only; live accounts need X-03 | `destinations.js` |
| R12.6 | Production integration verification (Render, storage providers, notifications) | 9 | Open | Blocked by X-03/X-07 |

## §14 Phase 9 additions (recorded in Phase 8)

| ID | Requirement | Phase | Status | Existing basis |
|---|---|---|---|---|
| R14.1 | Procurement pricing-revision report | 9 | Implemented; authorized workbook tested | `procurement.pricing-revisions` |
| R14.2 | Previous-price comparison across demands | 9 | Implemented; authorized workbook tested | `procurement.previous-price-comparison` |
| R14.3 | Carry-forward allocation reports | 9 | Implemented; authoritative source balance tested | `material_demand.carry-forward-allocations` |
| R14.4 | Live verification of backup destinations, external scheduler and Web Push on real devices | 9 | Open (X-03, X-04, T-02, T-03) | BACKUP.md §14 |

## §13 Later phases (after the current V2 roadmap)

| ID | Requirement | Phase | Status | Existing basis |
|---|---|---|---|---|
| R13.1 | Company Mail: Microsoft Outlook / 365 integration as an independent module | 10 | Open (not started by instruction) | — |
| R13.3 | Outlook Calendar | 11 | Open (not started by instruction) | — |
| R13.4 | OneDrive / SharePoint workspace (beyond backups) | 12 | Open (not started by instruction) | Phase 8 OneDrive connection is backup-only |
| R13.2 | Real-device testing (iPhone, Android, Safari) | 9 | Open | Latest isolated Chrome 320/390/768/1280/1440; actual devices/Safari not tested |


## Independent Phase 9 follow-up

P-24 uses the existing HR policy editor (1–100%, historical 25% default), shared
balance classification and audited revisions, migration 67. Backup activity is
registered as the 109th report under existing audit/view authority; original 105
plus three procurement reports are preserved. Exact timestamp cursors and batched
attendance draft saves fix measured 2,000-employee defects. Security corrections
and residual moderate advisories are in PHASE9_SECURITY.md; recovery and PDF
acceptance are in PHASE9_RECOVERY.md and PHASE9_PDF_REVIEW.md. No historical
requirement ID was removed. Latest test confirmation remains in TESTING.md.
