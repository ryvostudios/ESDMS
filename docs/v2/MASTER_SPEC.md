# ESDMS V2 — Master Development and Implementation Specification

> Owner-issued specification for the V2 upgrade (received 2026-12-09), kept
> verbatim so later sessions don't depend on chat history. Requirement IDs
> used in [TRACEABILITY.md](./TRACEABILITY.md) refer to the section numbers
> below (e.g. `R6.2` = §6.2). Progress is tracked in
> [CURRENT_STATUS.md](./CURRENT_STATUS.md), not here.

## 1. Project context

You are the lead software engineer, system architect, security engineer, UI/UX designer and QA engineer responsible for upgrading the existing E-Set Digital Management System (ESDMS).

Repository: https://github.com/ryvostudios/ESDMS

Local project: `~/Projects/ESDMS`

Last verified baseline:
- Branch: `main`
- Commit: `03552e0`
- Frontend: 411/411 tests passed.
- Backend: 893/894 tests passed, with one known local PostgreSQL authentication-related failure.
- Database: 48 migrations.
- Working tree: clean.
- GitHub authentication: configured locally.

Verify the actual current state before proceeding. Do not assume the baseline remains unchanged.

This is an upgrade of an existing enterprise management system, not a new project. Preserve all existing operational functionality, company records, security boundaries, business workflows and design consistency.

Read `AGENTS.md`, README, architecture, security, decisions, module specifications, handover documents, existing migrations, source files and relevant tests before making substantial changes.

## 2. Engineering priorities

Follow this strict priority order:

1. Security
2. Data integrity
3. Authorization and isolation
4. Correctness
5. Simplicity
6. Maintainability
7. Module independence
8. Auditability
9. Reliability
10. Testability
11. Performance
12. User experience
13. Development speed

Never weaken security to solve a development problem.

Do not introduce unnecessary dependencies, unnecessary microservices, duplicated logic, oversized abstractions or unrelated refactoring.

Continue using the existing React, Vite, JavaScript, Express, PostgreSQL and PWA architecture unless a change is explicitly justified.

## 3. Mandatory component-based architecture

This is a fundamental, permanent requirement.

ESDMS must become an extensible, component-based enterprise management platform.

Continue with a modular monolith. Do not convert the application into microservices unnecessarily.

Each business module must own its:

- Frontend pages and components.
- Backend routes, controllers, services and repositories.
- Database schema responsibilities and forward-only migrations.
- Permissions.
- Business logic.
- Configuration.
- Navigation entries.
- Notifications.
- Report definitions.
- Tests.
- Documentation.
- Module metadata and dependency declarations.

Introduce a centralized module registry and lifecycle management system.

The registry should support:

- Stable module identifier.
- Human-readable name and description.
- Category.
- Implementation status.
- Lifecycle state.
- Dependencies.
- Registered permissions.
- Navigation entries.
- Dashboard widgets.
- Configuration sections.
- Report definitions.
- Supported notification events.
- Company-wide and site-specific availability where appropriate.

Support these module states:

- Enabled.
- Read-only.
- Disabled.
- Maintenance.
- Not implemented.

The system must be designed so future developers can introduce a module without rewriting the application shell, permission engine, reporting center, navigation or IT administration center.

Use code-defined, trusted module registration. Do not allow arbitrary executable code or untrusted plugins to be uploaded through the administration UI.

### Module independence

Disabling one module must not unnecessarily affect unrelated modules.

Disabling Gate Pass must not stop Workforce, Leave, Attendance or unrelated Procurement operations.

Disabling IT Help Desk must not affect the rest of the platform.

Disabling Attendance must preserve existing attendance records, employee records and earned rotation balances.

Disabling a module must never delete its database tables, historical records, documents or configuration.

Actual dependencies must be explicitly declared. Where a dependency is unavoidable, provide safe restrictions, clear explanations and dependency-aware lifecycle transitions.

Do not silently cascade-disable unrelated modules.

For connected business workflows such as Procurement, IPO, Delivery Challan and Receiving, implement safe transition rules for outstanding operations.

Allow authorized users to review historical data in read-only mode.

Enforce module availability on the backend, not merely through hidden frontend navigation.

Handle background jobs, notifications, reports, direct API requests and existing authenticated sessions consistently with module state.

Keep authentication, core authorization, security, audit logging, module management and essential recovery infrastructure protected from accidental disabling.

Use documented module interfaces and durable events where justified. Avoid directly modifying another module's internal tables from unrelated business logic.

Update `AGENTS.md` and architecture documentation to make these modularity requirements permanent for future development agents.

## 4. Phase 0 — Development environment and baseline stabilization

Before implementing new features:

- Fetch and inspect the latest GitHub state.
- Verify the working tree.
- Create a dedicated development branch.
- Preserve the existing project and all previous local checkouts.
- Establish an isolated PostgreSQL test cluster with SCRAM password authentication.
- Do not run destructive role-management tests against the shared Homebrew PostgreSQL cluster.
- Ensure tests cannot delete or modify runtime roles used by other local projects.
- Investigate the previously reported 893/894 backend result.
- Establish a fully passing backend baseline without weakening the failing authentication test.
- Run database release provisioning against the explicitly identified disposable development environment.
- Verify API health and readiness.
- Review dependency security advisories.
- Apply narrowly scoped, justified dependency security fixes and verify compatibility.
- Do not blindly execute `npm audit fix --force`.
- Review the documented database function search-path hygiene issue and fix it through a new forward-only migration if appropriate.
- Correct outdated architecture and module documentation.
- Establish GitHub CI for isolated backend and frontend regression testing where practical.
- Verify the GitHub identity has the necessary repository write permissions.
- Review repository visibility and report any sensitive tracked content. Do not change repository visibility without approval.

Never touch existing production or staging databases during development.

Do not use real company records or personal cloud accounts as development fixtures.

Create a baseline implementation report and Git checkpoint.

## 5. Phase 1 — PWA installation and application experience

ESDMS is already a Progressive Web App. Improve the installation experience rather than building a separate application.

Implement a clearly visible **Install ESDMS** button for both desktop and mobile users.

Include installation access from:

- Login page.
- Desktop sidebar.
- Mobile navigation menu.
- User profile menu.
- Application help section.

Support:

- Windows Chrome and Edge.
- macOS Chromium browsers.
- Android supported browsers.
- iPhone and iPad.
- macOS Safari where supported.

Use the browser's native installation prompt when available.

For browsers that do not expose a programmatic installation prompt, provide accurate, platform-specific installation instructions through an attractive modal.

Never display a fake successful installation or claim that iOS installation has completed when it has not.

Detect installed standalone mode and avoid repeatedly displaying installation prompts.

Include:

- Correct application icons.
- Existing CMS branding integration.
- Install status detection where supported.
- Offline connection indicator.
- Application update notification.
- User-friendly installation instructions.
- Responsive and accessible interfaces.

Do not cache private employee data, API responses, authentication information or financial records in the PWA service worker.

Preserve existing service worker security restrictions.

## 6. Phase 2 — IT Administration Center and dynamic access management

Expand the existing System Administration/CMS into a professional IT Administration Center.

The IT Manager must be able to administer the application graphically through their normal employee account.

Routine administration should not require terminal commands, SQL editing or source code changes.

### 6.1 Protected IT Manager role

Introduce a protected IT Manager/System Administrator authority.

The company's IT Manager should have comprehensive application-level administration access, including:

- Module management.
- User management.
- Role management.
- Permission management.
- Password reset management.
- CMS.
- Branding.
- Navigation configuration.
- Integration management.
- Backup management.
- Notification configuration.
- System settings.
- Maintenance mode.
- System health.
- Audit review.
- Authorized reporting.

Keep employee job designation separate from application authority.

HR should be able to select the IT Manager designation and initiate the protected role assignment graphically. The protected authority must require an explicitly authorized bootstrap or approval process.

Do not grant unrestricted system access merely because someone types "IT" into a job title field.

An existing ordinary HR or UM account must not be able to promote itself into unrestricted system administration.

Provide a secure one-time bootstrap process and a graphical management workflow afterward.

### 6.2 Password management

The authorized IT Manager must be able to initiate a password reset for any account, including the CEO.

Implement a dedicated, protected recovery workflow for privileged accounts.

Requirements:

- Recent authentication or step-up authentication.
- MFA for sensitive privileged operations.
- Mandatory administrative reset reason.
- Secure, expiring reset token or appropriately controlled temporary credential.
- Forced password change where applicable.
- Session revocation.
- Security notification to the account owner through an appropriate verified channel.
- Permanent audit trail.
- Rate limiting.
- No exposure of existing passwords or password hashes.
- No silent impersonation feature.

Prefer a reset mechanism where the account owner establishes their own new password.

Keep the original CEO protected against deletion, unauthorized demotion and deactivation.

Do not broadly bypass existing CEO governance protections. Implement the specifically authorized password recovery capability separately.

### 6.3 Dynamic roles and graphical permissions

Allow authorized HR, UM and IT staff to create and manage custom application roles.

Examples:

- Admin Lead.
- Assistant HR Manager.
- Site Engineer.
- Store Keeper.
- Procurement Manager.
- HSE Officer.
- WTG Supervisor.
- Custom company-defined roles.

Provide a graphical role editor with:

- Role name.
- Description.
- Access scope.
- Searchable permissions.
- Permissions grouped by module.
- Checkbox-based permission selection.
- Select all within permitted groups.
- Expandable categories.
- Permission explanations.
- Role duplication.
- Role templates.
- Assigned employee list.
- Effective permission preview.
- Role usage information.
- Safe archival.
- Change history.

Display understandable English permission labels rather than raw codes.

For example:

- View site attendance.
- Mark daily attendance.
- Correct historical attendance.
- Approve leave requests.
- View procurement prices.
- Manage employee documents.

Preserve stable internal permission identifiers.

HR and UM should be able to view the complete human-readable permission catalog, including permissions they cannot grant.

Clearly distinguish:

- Viewable permissions.
- Grantable permissions.
- Protected permissions.
- Effective permissions.
- Explicit DENY overrides.
- Site and department scope.

Maintain explicit DENY precedence and existing authorization rules.

Enforce delegation ceilings on the backend. Users cannot grant themselves or others authority beyond their delegated powers.

Review all existing hardcoded role checks and migrate them carefully toward appropriate capability checks while retaining genuine protected-role invariants.

Do not break existing role behavior or silently widen existing users' permissions.

### 6.4 Module Management interface

Create a dedicated graphical Module Management section.

For every registered component, display:

- Module name.
- Description.
- Current state.
- Implementation status.
- Dependencies.
- Applicable site scope.
- Impact of changing its state.
- Configuration access.
- Recent configuration changes.

Allow the IT Manager to enable, disable, place in maintenance or make a supported module read-only.

Before dangerous changes, show affected workflows and require confirmation.

Unimplemented modules may appear in the registry as unavailable or planned, but must not pretend to be functional.

### 6.5 CMS and administration capabilities

Extend existing CMS functionality with structured, validated controls for:

- Company branding and logos.
- Supported theme colors.
- Application identity.
- Login page content.
- Dashboard announcements.
- Support information.
- Help content.
- Navigation ordering.
- Module visibility.
- Supported PDF branding and templates.
- Notification templates.
- Integration settings.
- Company settings.
- Maintenance notices.

Do not expose arbitrary SQL execution, shell commands, JavaScript injection, raw server credentials or unrestricted HTML.

Retain immutable historical issued documents.

### 6.6 System health and administration overview

Provide an IT dashboard containing:

- Current application revision.
- API availability.
- Database readiness.
- Migration status.
- Storage provider status.
- Notification delivery status.
- Backup status.
- Enabled and disabled modules.
- Failed jobs.
- Recent security activity.
- Relevant system warnings.

Show accurate, independently verified status values. Never display fabricated healthy statuses or simulated production metrics.

## 7. Phase 3 — On-site attendance management

Create a dedicated Attendance module.

Attendance applies only to eligible employees assigned to the relevant site.

Employees working outside the on-site attendance system must not be incorrectly included in the daily roster.

### 7.1 Attendance authority

Introduce an Admin Lead role template with appropriate attendance permissions.

Authorized Admin Leads should be able to mark attendance for employees within their assigned site.

HR and UM should receive appropriate attendance viewing and management capabilities according to configured permissions.

Keep permissions independent of job designation.

### 7.2 Daily attendance interface

Create a simple, fast checklist-based attendance interface optimized for desktop and mobile.

Include:

- Date selection.
- Site selection within authorized scope.
- Employee photograph.
- Employee name.
- Employee ID.
- Department.
- Position.
- Search.
- Department filter.
- Attendance status filter.
- Bulk actions.
- Remarks.
- Draft saving.
- Final submission.
- Attendance completion indicator.

Attendance statuses should support:

- Unmarked.
- Present.
- Absent.
- On Rotation.
- Approved Leave.
- Off Duty.
- Public Holiday.
- Half Day, where company policy supports it.
- Other authorized statuses.

Leave categories should be linked to the configured leave type rather than duplicated as unrelated free-text statuses.

Allow bulk marking of remaining eligible employees as present.

Do not silently mark unrecorded employees absent or present without an authorized action or approved policy.

Automatically identify employees with approved leave or scheduled rotation.

Distinguish scheduled status from actual attendance. Flag discrepancies for authorized review instead of silently overwriting records.

Support active employment dates, site assignments, transfers, joining dates and separation dates.

### 7.3 Attendance history and corrections

Provide:

- Daily attendance records.
- Monthly attendance registers.
- Annual summaries.
- Employee-specific attendance calendars.
- Department-wise attendance.
- Missing submission indicators.
- Attendance correction workflow.
- Historical attendance locking.
- Configurable correction window.
- Mandatory correction reasons where appropriate.
- Audit history.
- Authorized Excel exports.

Employees must be able to view their own attendance and submit correction requests.

Authorized staff can approve or reject correction requests.

If a correction changes rotation eligibility, reconcile the affected entitlement through audited, idempotent ledger adjustments.

Never duplicate earned days when attendance is submitted or corrected multiple times.

Use the application's configured company timezone and date-only semantics consistently.

Handle concurrent submissions safely.

## 8. Phase 4 — Rotation and leave entitlement engine

Extend the existing rotation and leave modules. Preserve their existing records, workflows, permissions and audit history.

Do not create competing implementations of functionality already present in the repository.

### 8.1 Configurable rotation policies

HR must be able to create and configure rotation policies graphically.

Support:

- Required eligible working days.
- Rotation days earned.
- Accrual method.
- Employee eligibility.
- Assignment by employee or authorized bulk action.
- Effective dates.
- Carry-forward rules.
- Expiry rules.
- Maximum accumulation, if configured.
- Treatment of leave, absence, off-duty days and public holidays.
- Half-day behavior where applicable.
- Policy changes and historical versioning.

Examples such as 26 working days earning four rotation days are illustrative only.

The company's actual rotation formula has not yet been confirmed. Do not hardcode example policies as official company policy.

Support completed-cycle accrual and consider proportional accrual only if it can be implemented accurately without imposing unapproved company rules.

Do not automatically accrue rotation entitlement for existing employees until their applicable policy and starting balances are configured.

### 8.2 Carry-forward and expiry

Unused rotation days must accumulate with future rotation entitlement.

Implement one-year entitlement expiry as the requested default.

Use entitlement records with traceable:

- Earned amount.
- Earned date.
- Expiry date.
- Used amount.
- Remaining amount.
- Source attendance or cycle.
- Policy version.
- Adjustments.
- Expiry history.

Consume the oldest eligible unexpired entitlement first by default.

Expiry must remove availability, not erase historical records.

Provide notifications before entitlement expiry.

Handle leap years, calendar anniversaries, partial use, corrections, cancellation and concurrent requests.

Use transactional and idempotent calculations.

Provide a graphical opening-balance setup and adjustment mechanism for authorized HR staff, with mandatory reasons and audit trails.

Do not fabricate historical attendance or historical entitlement balances during migration.

### 8.3 Leave policy management

Allow HR to create and configure leave categories without source code changes.

Support categories such as:

- Annual Leave.
- Casual Leave.
- Sick Leave.
- Emergency Leave.
- Compassionate Leave.
- Marriage Leave.
- Unpaid Leave.
- Company-defined leave types.

Each category should support appropriate:

- Eligibility.
- Entitlement allowance.
- Accrual or allocation method.
- Approval workflow.
- Paid or unpaid classification.
- Calendar-day or working-day calculation.
- Supporting-document requirements.
- Carry-forward.
- Expiry.
- Applicable employee or employment type.

The requested default expiry period is one year for applicable leave entitlements.

Do not impose expiry on leave categories where company policy or applicable employment requirements prohibit it. Allow authorized HR configuration.

Implement approved leave reservations and deductions consistently, including cancellation and amendment reconciliation.

Prevent overlapping requests, unauthorized negative balances and double deductions.

### 8.4 Leave and rotation requests

Employees must be able to request leave and rotation through ESDMS.

Request form requirements:

- Request type.
- Start date.
- End date.
- Calculated duration.
- Available entitlement.
- Requested entitlement.
- Employee reason.
- Optional or policy-required supporting documents.
- Optional duty handover information.
- Validation.
- Submission confirmation.

Employees should be able to:

- View request history.
- Track request status.
- Respond to clarification requests.
- Attach additional evidence.
- Withdraw eligible pending requests.
- Request amendments or cancellation when appropriate.

### 8.5 HR approval workflow

When an employee submits a request, authorized HR staff must receive an in-app notification.

HR can:

- Approve.
- Reject.
- Request more information.
- Transfer to a specific authorized UM.
- Add a decision reason, optionally.
- Add an authorized internal note.
- Review available balances and attendance history.
- Review staffing availability before deciding.

When clarification is requested, notify the employee and allow them to respond through the same portal.

After an employee responds, notify the assigned reviewer.

### 8.6 Upper Management review

HR must be able to transfer a request to any eligible UM within the relevant authorized scope.

The selected UM receives a notification and can:

- Approve.
- Reject.
- Request more information.
- Add an optional decision reason.
- Return the request to HR where authorized.

HR retains appropriate visibility and request history.

Prevent cross-site unauthorized transfers.

Maintain clear assignment ownership and avoid conflicting decisions by multiple reviewers.

Support audit history for every transfer, response and final decision.

### 8.7 Request conversation thread

Implement a conversation thread within each leave or rotation request.

Include:

- Sender identity.
- Timestamp.
- Message.
- Authorized attachments.
- Employee-visible replies.
- Separately protected internal management notes.
- Status changes.
- Reviewer transfers.
- Decision history.

Do not build an unnecessary general-purpose chat application.

No employee should approve their own request.

All entitlement deductions, approval decisions and related notifications must commit consistently.

## 9. Phase 5 — Workforce dashboards and employee self-service

### 9.1 HR and UM dashboard

Create a visually polished management dashboard showing authorized data for the relevant site or company scope.

Include:

- Total active employees.
- Employees present.
- Employees absent.
- Employees on rotation.
- Employees on leave.
- Breakdown by leave type.
- Pending requests.
- Upcoming rotations.
- Upcoming leave.
- Expected return dates.
- Employees with accumulated rotation.
- Expiring entitlements.
- Missing attendance submissions.
- Attendance trends.
- Department-wise workforce availability.
- Staff shortages and conflicts.

Use simple, attractive and meaningful visualizations:

- KPI cards.
- Donut charts.
- Bar charts.
- Line charts.
- Progress indicators.
- Calendar views.

Use actual application data, never fabricated dashboard metrics.

Every graph must have accessible labels, empty states and appropriate loading/error states.

Support useful site, department and date filters.

### 9.2 Workforce calendar

Create a workforce calendar showing:

- Approved leave.
- Scheduled rotations.
- Expected returns.
- Public holidays.
- Relevant staffing availability.
- Pending requests where authorized.

Allow department and site filtering.

Provide configurable minimum staffing warnings.

Staffing warnings should inform the reviewer rather than impose unapproved company policy.

Do not reveal private medical details or employee reasons to users who only require staffing information.

### 9.3 Employee personal dashboard

Every employee must have a simple My Workforce workspace.

Include:

- My attendance.
- Monthly attendance calendar.
- Current rotation balance.
- Accumulated rotation balance.
- Progress toward next entitlement.
- Remaining leave by category.
- Upcoming expiry dates.
- Request leave.
- Request rotation.
- My requests.
- Request conversations.
- Attendance correction requests.
- My documents.
- My notifications.
- Authorized personal Excel reports.

Clearly distinguish available, reserved, used and expired entitlements.

Employees must only access their own records unless additional access is explicitly authorized.

## 10. Phase 6 — Notifications and centralized Action Center

Extend the existing durable notification architecture.

Support notifications for:

- New leave requests.
- New rotation requests.
- Clarification requests.
- Employee responses.
- Reviewer transfers.
- Approval and rejection.
- Attendance corrections.
- Newly earned rotation entitlement.
- Upcoming entitlement expiry.
- Upcoming leave and rotation.
- Expected return dates.
- Missing attendance submissions.
- Important company announcements.
- Backup completion and failure.
- Relevant administrative security events.

Provide:

- Notification bell.
- Unread counter.
- Read and unread management.
- Mark all as read.
- Notification history.
- Direct links to relevant authorized records.
- Notification preferences where appropriate.

Use durable, idempotent event processing.

Do not expose sensitive information in lock-screen notifications.

Implement an extensible Action Center that combines authorized pending tasks across participating modules, including existing Gate Pass and Procurement approvals where compatible.

Modules should register their action types rather than require hardcoded changes throughout the Action Center.

Do not rewrite existing approval engines unnecessarily.

Prepare an extensible foundation for future browser/mobile push delivery, but do not claim that production push or WhatsApp delivery works unless genuinely configured and tested.

## 11. Phase 7 — Professional Excel Reports and Exports Center

Introduce a centralized Reports & Exports Center while preserving contextual export buttons in individual modules.

Extend the existing ExcelJS reporting architecture.

Every business module should register its supported reports through a standard report interface.

Support authorized reports for:

### Workforce

- Employee master records.
- Site-wise employee lists.
- Department-wise employee lists.
- Daily attendance.
- Monthly attendance register.
- Annual attendance summary.
- Attendance correction history.
- Leave requests and approvals.
- Leave entitlement balances.
- Leave expiry reports.
- Rotation calculations.
- Rotation balances and history.
- Upcoming employee availability.
- Compensation records.
- Employment contracts.

### Operations

- Gate Pass history.
- Driver records.
- Vehicle records.
- Material catalog.
- Material demands.
- Procurement history.
- IPOs.
- Delivery Challans.
- Material receiving.
- Other existing implemented operational reports.

### Administration

- User accounts.
- Role assignments.
- Permission catalog.
- Effective permissions.
- Module configuration.
- Authorized audit history.
- Backup activity.

Support:

- Date ranges.
- Site filters.
- Department filters.
- Employee filters.
- Status filters.
- Individual Excel downloads.
- Multiple worksheets in one workbook.
- Multiple report files in a ZIP.
- Appropriate summary sheets.
- Large report handling.

### Excel quality requirements

Produce professionally formatted XLSX files, not raw CSV files disguised as Excel.

Include:

- Company branding.
- Report title.
- Reporting period.
- Generation timestamp.
- Consistent column sizing.
- Styled headers.
- Frozen rows.
- Auto filters.
- Appropriate numeric and date formats.
- Conditional formatting.
- Totals and summaries.
- Legends.
- Print layout.
- Page orientation.
- Proper worksheet names.
- Consistent report naming.

Monthly attendance registers should display dates as columns and employees as rows, with clear attendance codes and totals.

Protect against Excel formula injection.

Enforce report permissions and field-level confidentiality at the backend.

Do not export password hashes, session tokens, OAuth credentials, secret configuration or unauthorized financial information.

Audit sensitive exports.

## 12. Phase 8 — Automated backup and recovery system

Create an independent Backup & Recovery component within the IT Administration Center.

The user wants all ESDMS data backed up to authorized company cloud storage every week after integration.

Support:

- Existing Dropbox integration where appropriate.
- Google Drive integration.
- Microsoft OneDrive integration.

Inspect and reuse the existing cloud storage abstractions rather than creating unrelated provider implementations.

Keep backup destinations and routine operational file-storage selection independently configurable.

Use minimum necessary OAuth permissions and encrypted credential storage.

### 12.1 Backup types

Implement two separate backup categories.

#### Management archive

Human-readable exports containing authorized business data in professionally formatted Excel, PDF and ZIP formats.

Management archives must respect confidentiality boundaries.

#### Disaster recovery backup

A complete, encrypted recovery package containing:

- PostgreSQL business database and required schema information.
- Uploaded employee documents.
- Operational documents.
- Official PDFs.
- Evidence images.
- Application configuration.
- Module configuration.
- Roles and permissions.
- Audit history.
- Required private storage objects.
- Recovery manifest.

A database dump alone is not a complete backup.

Include all required externally stored objects or a verified recoverable copy of them.

Document how platform-managed database identities, encryption keys and environment-specific secrets are safely recovered without placing them in ordinary management archives.

### 12.2 Backup scheduling

Support automatic weekly comprehensive backups.

Support configurable daily database backups as an additional option.

Allow:

- Scheduled backup day and time.
- Configured timezone.
- Retention period.
- Backup destination.
- Manual backup.
- Backup history.
- Retry failed backup.
- Backup progress.
- Provider connectivity check.
- Last successful backup.
- Next scheduled backup.
- Verification status.
- Storage usage where available.

The scheduler must be durable and resilient to application restarts, multiple instances and sleeping hosting services.

Do not rely solely on an in-memory timer running inside the Express process.

Select an appropriate scheduling architecture compatible with the actual hosting environment and document any hosting-plan limitations or external scheduler requirements.

Do not claim that automatic backups will run reliably until scheduling is actually configured and verified.

### 12.3 Backup integrity and security

Implement:

- Authenticated encryption.
- Secure key handling.
- Integrity checksums.
- File and database manifests.
- Consistency verification.
- Resumable uploads where supported.
- Retry policies.
- Concurrency locks.
- Idempotent backup jobs.
- Clear failure states.
- Audit trails.
- Temporary file cleanup.
- Configurable retention.

Use separate access permissions for management archives and full recovery backups.

The IT Manager and other explicitly authorized recovery personnel must be able to access backup history and initiate approved recovery operations.

Ordinary HR and UM users must not gain access to unrestricted database dumps merely because they can download Excel reports.

Use dedicated company cloud folders and appropriate provider-side access restrictions.

Never create public backup links.

Retention cleanup must only remove identified, application-owned backup objects within the configured destination.

### 12.4 Recovery workflow

Provide graphical recovery guidance, backup verification and controlled restore initiation.

Production restoration is destructive and must require explicit confirmation, target verification, fresh backup protection, maintenance controls and authorized approval.

Do not expose an unrestricted restore endpoint.

Test restoration into an isolated environment using synthetic data.

Verify that database records and private files can actually be recovered.

Do not connect personal cloud accounts or perform real production backups without explicit authorization.

If provider credentials or company consent are unavailable, finish the provider implementation, configuration interface, mocked integration tests and documented setup procedure. Clearly report live verification as pending.

## 13. Future extensibility

Prepare the architecture to support future independent components such as:

- IT Help Desk.
- IT Asset Management.
- Inventory and stock ledger.
- Maintenance.
- HSE.
- Company Document Center.
- Employee directory.
- Employee onboarding and offboarding.
- Approval delegation.
- Digital duty handover.
- Global search.
- Public holiday management.
- Document expiry reminders.
- Biometric attendance integration.
- Multilingual interface.
- Advanced announcements.

These are architectural extension targets, not authorization to implement every future business module immediately.

Public holiday configuration, staffing warnings and simple duty handover fields may be implemented where needed by the current attendance and leave requirements.

Do not introduce full IT Help Desk, IT Asset Management, Inventory, Maintenance or HSE workflows during this upgrade without separately approved business requirements.

## 14. UI/UX requirements

Maintain the existing ESDMS visual identity while improving interface consistency.

The application must look like a professional enterprise management system.

Requirements:

- Clean and modern.
- Minimalistic.
- Responsive.
- Fast.
- Accessible.
- Clear typography.
- Consistent spacing.
- Useful visual hierarchy.
- Meaningful charts.
- Simple navigation.
- Understandable English labels.
- Proper mobile layouts.
- Existing light/dark theme compatibility where supported.
- No unnecessary visual effects.
- No generic AI-generated dashboard appearance.
- No cluttered cards.
- No excessive whitespace.
- No decorative charts without meaningful data.

Reuse existing shared UI components wherever appropriate.

Extend reusable components for tables, filters, charts, calendars, status indicators, permission checklists, confirmation dialogs and report configuration.

Every interface must have meaningful loading, empty, error, permission-denied and success states.

Use accessible keyboard navigation and appropriate touch target sizes.

Test representative desktop, tablet and mobile viewport sizes.

## 15. Security and data integrity

Maintain and extend existing security controls.

Specifically preserve:

- HttpOnly session cookies.
- Session revocation.
- Argon2 password hashing.
- Backend validation.
- Explicit DENY precedence.
- Site and department isolation.
- Restricted PostgreSQL runtime identity.
- Database ownership separation.
- Row-level security.
- Private storage.
- Confidential procurement prices.
- Transactional business workflows.
- Immutable issued documents.
- Audit logging.
- Durable notifications.

Implement MFA and step-up authentication using a justified, secure design for sensitive privileged administration.

Use permission checks on every protected operation.

Do not trust frontend visibility, user-supplied role values, module states or scope parameters.

Prevent privilege escalation through:

- Custom roles.
- Role assignment.
- Permission overrides.
- IT bootstrap.
- Password recovery.
- Module configuration.
- Report exports.
- Backup access.
- Cross-site transfers.

Use appropriate transaction locks, uniqueness constraints and database invariants for attendance, entitlements, request decisions and scheduled jobs.

All schema changes must use new forward-only migrations.

Do not edit previously applied migrations.

Do not commit secrets, database dumps, personal OAuth tokens, production environment files or real employee data.

## 16. Testing and acceptance requirements

Every phase must include focused tests before proceeding.

Add backend and frontend tests for all new functionality.

Verify:

- Module independence.
- Module disabling and re-enabling.
- Read-only behavior.
- Dependency restrictions.
- Direct API access restrictions.
- Existing session behavior after permission changes.
- Dynamic role creation.
- Delegation ceilings.
- Explicit DENY precedence.
- Protected IT authority.
- CEO recovery security.
- Cross-site isolation.
- Attendance creation and correction.
- Concurrent attendance submissions.
- Attendance historical locking.
- Rotation accrual.
- Carry-forward.
- Entitlement expiry.
- Leap-year and date-boundary behavior.
- Approval and rejection.
- Request clarification.
- HR-to-UM transfer.
- Employee replies.
- Duplicate approval prevention.
- Cancellation reconciliation.
- Notification idempotency.
- Report scope and confidentiality.
- Excel formatting and injection protection.
- Backup scheduling.
- Backup encryption.
- Backup retry behavior.
- Provider failure behavior.
- Backup verification.
- Isolated restore.
- Mobile responsiveness.
- PWA installation behavior.
- Existing Gate Pass workflows.
- Existing Workforce workflows.
- Existing Procurement, IPO, Delivery Challan and Receiving workflows.
- Existing CMS and cloud storage functionality.

Use synthetic test data.

Run all existing regression suites in an isolated environment.

Run frontend lint, production build and relevant real-browser tests.

Browser tests must include actual interactions rather than merely checking that a page renders.

Do not mark a feature complete if it is only represented by a mockup, disabled button, hardcoded sample, incomplete API or untested implementation.

## 17. Development sequence

Execute the project in the following order:

Phase 0 — Environment isolation and baseline stabilization.

Phase 1 — PWA installation and application experience.

Phase 2 — Module registry, dynamic roles, IT Administration Center and security foundation.

Phase 3 — On-site Attendance.

Phase 4 — Rotation, Leave and request workflow engine.

Phase 5 — Workforce dashboards and employee self-service.

Phase 6 — Notifications and Action Center.

Phase 7 — Professional Reports and Exports Center.

Phase 8 — Automated backup and recovery.

Phase 9 — Comprehensive security review, regression testing, UI inspection, documentation and release preparation.

Before each phase:

1. Inspect the relevant implementation.
2. Identify affected files and dependencies.
3. Define the phase's acceptance criteria.
4. Identify security and data-integrity risks.
5. Implement in small, coherent changes.
6. Run focused tests.
7. Review the diff.
8. Update documentation.
9. Create a clean Git checkpoint.

Do not make one enormous unreviewable commit.

Proceed through independent, safe phases without repeatedly asking for confirmation on routine engineering decisions.

However, do not invent unresolved company policies or bypass genuine security, data-integrity or external-access blockers.

Where company business rules are unknown, implement configurable policies and explicitly document the decisions that require company confirmation.

## 18. GitHub workflow

Use the existing repository:

https://github.com/ryvostudios/ESDMS

Work on a dedicated branch such as:

`feature/esdms-v2-platform`

Create meaningful phase-level commits.

Before committing:

- Review `git diff`.
- Check for accidentally tracked secrets.
- Run relevant tests.
- Verify documentation.
- Ensure the changes belong to the intended phase.

Push reviewed development checkpoints to the feature branch.

Do not push directly to main.

Do not merge into main or deploy to Render or Supabase without explicit release approval.

If GitHub Actions or hosting integrations could automatically deploy the feature branch, inspect and report the behavior before pushing.

Create or update a pull request when the implementation is ready for review.

## 19. Progress preservation and handover

This project may require multiple Claude sessions and may encounter subscription usage limits.

Create and maintain a repository documentation area for the ESDMS V2 upgrade.

Include:

- Master implementation specification.
- Requirements traceability matrix.
- Architecture decisions.
- Phase roadmap.
- Current progress.
- Database migration notes.
- Module registry documentation.
- Security review.
- Testing reports.
- Unresolved company policy decisions.
- External integration prerequisites.
- Release checklist.
- Resume instructions.

Keep a concise `CURRENT_STATUS.md` or equivalent progress document updated at every meaningful checkpoint.

A new Claude or Codex session must be able to continue from the repository without relying on previous chat history.

Record the latest completed phase, active branch, commit, test results, known blockers and exact next action.

## 20. Mandatory implementation report

At the end of every meaningful development response, provide a structured report containing:

- Phase completed or currently in progress.
- Features implemented.
- Changes made.
- Files created and modified.
- Database migrations added.
- Permissions introduced or changed.
- Security considerations.
- Commands executed.
- Tests executed and exact results.
- Browser verification.
- Screenshots or evidence where appropriate.
- Git branch.
- Git commit hash.
- Push status.
- Known issues.
- Unverified external integrations.
- Outstanding company decisions.
- Remaining work.
- Exact next recommended action.

Never claim a test passed unless it was actually executed successfully.

Never claim a component is complete if important functionality remains simulated or unimplemented.

## 21. Begin execution

Start immediately with Phase 0.

Inspect the current repository and create the implementation specification, requirements traceability matrix and development roadmap.

Establish the isolated test environment and correct the known baseline problems.

Then proceed with Phase 1 and subsequent phases in the specified dependency order, subject to successful verification and genuine blocking conditions.

Use existing project functionality wherever possible.

Do not rebuild ESDMS from scratch.

Do not touch production data.

Do not deploy.

Do not merge to main.

The final objective is a secure, visually professional, component-based ESDMS enterprise platform that ordinary employees, HR, Upper Management and IT personnel can operate easily without requiring technical knowledge.
