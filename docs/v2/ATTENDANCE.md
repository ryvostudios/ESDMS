# Attendance module (V2 Phase 3)

On-site daily attendance for **enrolled** employees. It's an independent
module (`attendance`), registered in the module registry, gated by
`moduleGate("attendance")`, and depends only on Workforce.

## Where things live

| Concern | Backend (`backend/src/modules/attendance/`) | Frontend (`frontend/src/modules/attendance/`) |
|---|---|---|
| Manifest | `attendance.module.js` | navigation via the manifest; `components/AttendanceTabs.jsx` |
| Scope rules | `attendance.authorization.js` | — |
| Policy, statuses, holidays, eligibility | `attendance.policy.js`, `attendance-config.service.js` | `pages/AttendanceSettingsPage.jsx` |
| Daily sheet, drafts, finalize | `attendance-sheet.service.js` | `pages/AttendanceSheetPage.jsx` |
| Corrections, amendments, history | `attendance-corrections.service.js` | `pages/AttendanceCorrectionsPage.jsx`, `MyAttendancePage.jsx` |
| Employee calendar, overview | `attendance-insights.service.js` | `MyAttendancePage.jsx`, `AttendanceOverviewPage.jsx` |
| Excel reports | `attendance-reports.service.js` | `AttendanceReportsPage.jsx` |
| Notifications, reminders | `attendance.notify.js`, `attendance.jobs.js` | (shared notification bell) |
| Integration contract (Rotation) | `attendance.read-model.js` | — |
| Schema | migration `1787444000000_attendance-foundation` | — |

## Data model

| Table | Purpose |
|---|---|
| `attendance_policies` | Company default (`site_id NULL`) plus optional per-site override: half-day on/off, correction window (NULL = no time limit), finalize notice, missing-sheet reminders. Nothing is pre-set as company policy. |
| `attendance_statuses` | Catalogue. Each status has a stable `code` and a fixed semantic `category` (PRESENT, ABSENT, LEAVE, ROTATION, OFF_DUTY, PUBLIC_HOLIDAY, HALF_DAY, OTHER), a `credit` (0–1, informational until Phase 4 policy), an optional link to a leave type (LEAVE only), and core/archived flags. Seven core statuses are seeded. **Unmarked** is the absence of a status. |
| `attendance_eligibility` | Who takes part, from/to. Nobody is enrolled by the migration. Non-overlap is enforced under an employee row lock. |
| `public_holidays` | Company-wide or per site. |
| `attendance_sessions` | One sheet per site per company date, DRAFT → FINALIZED. |
| `attendance_records` | **UNIQUE (employee_id, attendance_date)** across all sites: a transfer day can't create two records. Site and department are snapshotted. |
| `attendance_correction_requests` | Employee requests. One pending per record; a DB check stops the reviewer being the requester. |
| `attendance_amendments` | Append-only (trigger) history of every change to finalized records, with from/to values and reason. |
| `attendance_events` | Append-only change feed for Rotation, one per finalized record version, unique (record, revision). |

All nine tables have RLS and runtime grants via `provision-db-roles.sql`. They
are covered by readiness (`attendance_present`), and classified by the QA reset
tool: records are removed; policies, statuses and holidays are kept.

## Rules

**Company dates.** Dates are `APP_TIMEZONE` calendar dates; no attendance is
recorded for future dates.

**Who is on a sheet (site S, date D).** Placed at S on D (an ACTIVE temporary
assignment covering D wins; otherwise the latest employment assignment on or
before D), **and** employed on D (`joining_date ≤ D`, and either still ACTIVE
or separated after D; the separation date is the company date of the latest
`STATUS_CHANGED` to RESIGNED/TERMINATED/INACTIVE), **and** enrolled on D.
Records for people no longer expected stay visible, flagged, never dropped.

**Transfer day.** The employee appears on the sheet of the site they're
placed at on that date. If they were already recorded at another site that
day, they're flagged `RECORDED_AT_ANOTHER_SITE` and can't be recorded twice
(409, plus the unique constraint).

**Drafts.**
- Marking is explicit; nothing is converted to present or absent
  automatically.
- "Mark remaining present" is a visible, confirmed client action.
- Saves carry the base revision. A stale save that would change values is
  refused (409); an identical replay succeeds, so retrying after a network
  failure is safe.

**Finalize.**
- Refused while anyone is unmarked.
- Idempotent: a retry with the finalized revision succeeds without effect.
- Writes one `FINALIZED` event per record, an audit entry, and an optional
  reviewer notice.
- Finalized sheets can't be edited as drafts.

**Corrections and amendments.**
- An employee asks for a correction of a finalized day; a reviewer at that
  site approves or rejects it.
- Only one decision can win (row lock plus PENDING check).
- Nobody decides or amends their own attendance.
- Authorized staff can amend directly with a reason and the current revision.
- Each applied change writes an amendment (with the original value), bumps
  the record revision, writes an `AMENDED` event and an audit entry, and
  notifies the employee.
- **Correction window:** with `correction_window_days` set, older dates are
  locked. Unset means no age limit (P-08), but every change is still an
  audited amendment.

**Half day.** Supported technically, off by default (P-07), enabled per site
by HR. Its credit is fixed at 0.5. How it counts toward rotation is Phase 4
policy.

**Leave.** Approved leave comes through `leave/leave.read-model.js` and is
shown as **planned**, separate from recorded attendance. Discrepancies are
flagged (e.g. `SCHEDULED_LEAVE_MARKED_PRESENT`), never overwritten. If Leave
is disabled or in maintenance, attendance keeps working and shows "leave
information unavailable".

**Rotation (scheduled).** There is no scheduled-rotation data before
Phase 4, so planned rotation isn't shown. Recorded `ROTATION` statuses work.

## Access

| Permission | Default holders |
|---|---|
| `attendance.self.view`, `attendance.self.correct` | every login role (own records only) |
| `attendance.view_site` | HR, Upper Management |
| `attendance.view_department` | granted explicitly (own department only) |
| `attendance.view_all` | CEO (company-wide viewing; doesn't allow acting at other sites) |
| `attendance.mark`, `attendance.finalize` | CEO; the **Admin Lead** template; explicit grants |
| `attendance.correct`, `attendance.corrections.review`, `attendance.eligibility.manage`, `attendance.policy.manage`, `attendance.export`, `attendance.audit.view` | CEO, HR |

- Site scope is enforced server-side for every route: acting at a site
  requires being assigned there, except for the CEO.
- An explicit DENY wins.
- IT controls module availability (Module Management); HR controls business
  policy.

## Module lifecycle

- **Outstanding work:** draft sheets and pending corrections block DISABLED;
  READ_ONLY and MAINTENANCE stay available.
- **Read-only:** reads work, writes get 409.
- **Disabled/maintenance:** 503 for every attendance route, including
  employees' own calendars. Data is kept and returns on re-enable.
- **Jobs and notifications:** reminders skip unavailable sites; queued
  attendance notifications wait (outbox pause).
- **Independence:** Gate Pass, Workforce, Procurement, Fleet, Leave and CMS
  are unaffected (tested).

## Integration contract for Rotation (Phase 4)

From `attendance/attendance.read-model.js`:

- **`finalizedAttendance(employeeId, from, to)`:** current finalized facts per
  day (record id, revision, category, credit, status code). Drafts are never
  included.
- **`eventsAfter(cursor, limit)`:** the append-only feed ordered by
  `(created_at, id)`.
  - Consumers keep the last `(createdAt, id)` and re-read with a small
    overlap window, because events commit with their transaction.
  - Consumers are idempotent by `(record_id, record_revision)`.
  - The highest revision per record is the truth.
  - There's no sequence, by design: the runtime role has no sequence
    privileges.

Rotation must not read attendance tables directly.

## Reports

Seven reports, registered in the manifest for the future Reports Center:
daily, monthly register (employees × dates with codes, totals, colours),
annual summary, employee, department, correction history, and missing
submissions.

- **Layout:** company branding, title, scope and period, generation time,
  styled headers, frozen identifying columns and header rows, filters,
  landscape print setup, summary and legend sheets.
- **Safety:** every string goes through `sanitizeCell` (formula injection).
- **Scope:** exports need `attendance.export` within the caller's
  site/department scope; employees can export only their own employee
  report. Every export is audited.

## Correction evidence

Employees can open **Evidence** on a pending correction in **My Attendance**
to attach up to three JPEG or PNG images, up to 5 MiB each. The server validates
the signature and decodes and re-encodes the image with a pixel limit. The
original supporting-details field is available independently of uploads.

The request owner and correction reviewers for the record's site (or the CEO
with review permission) can preview and download evidence. Only the owner can
add or remove evidence while the request is pending. Removal revokes access to
the file and keeps the history and private bytes for audit and recovery. Any
future physical purge needs an approved retention policy. Uploads and removals
audit the correction and attachment IDs at the attendance record's site.

## Not done (scoped out of Phase 3)

- **Notification preferences per user:** reminders and finalize notices are
  per-site policy toggles.
- **Action Center registration:** Phase 6. The candidate items are pending
  corrections and missing sheets.
