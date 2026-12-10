# Dashboards and Workforce Insights (V2 Phase 5)

Decisions are recorded as V2-ADR-012. Phase 5 is an aggregation and
experience layer. It owns no employee, attendance, leave or rotation
records.

## Registry

- **Where widgets are declared.** Each module declares widgets in its
  manifest (`dashboard: [...]`) with these fields:
  - `id`, `title`;
  - `permissions` (any of);
  - `requiresEmployee`, `scopes`;
  - `optional` (can be hidden), `priority` (ordering);
  - `drillDown`, `quickActions` (each with its own permissions).
- **What `GET /api/v1/dashboard` returns** (`shared/dashboard/dashboard.service.js`):
  the widgets the user may have. A widget is included only if:
  - the user holds one of its permissions, after DENY;
  - the user is an employee, where the widget requires it;
  - the owning module isn't DISABLED, MAINTENANCE or NOT_IMPLEMENTED at the
    user's site.

  After that, the app-wide settings and the user's own layout apply. A layout
  can only hide optional widgets or reorder them. It never grants anything:
  unknown ids, and widgets the user can't see, are ignored.
- **Front end.** `core/dashboard/widget-registry.js` maps each widget id to a
  lazily loaded component in its module. Each component:
  - fetches its own data from its module's existing, authorized API;
  - sits in an error boundary;
  - has loading, empty and unavailable states.

  A widget with no component renders its own permitted links. A new module
  adds its manifest entries and, optionally, one line in the registry.
- **Attention counts** (`GET /dashboard/attention`). Since Phase 6 these are
  the Action Center summary (`shared/actions/`, NOTIFICATIONS.md §4), each
  linking to `/actions?provider=…`. They run only where both the permission
  and the module allow it. Failures are isolated and logged, and are shown
  as "couldn't check".
- **Mandatory items.** "Needs your attention" can't be hidden. The
  maintenance notice appears on every page via the app shell; Phase 6 adds
  an optional "Announcements" widget.
- **Settings.** IT Manager and CEO (`dashboard.configure`, ordinary authority)
  set the default period and which optional widgets are off for everyone, in
  System Administration → Dashboards.

## Workforce Insights module (`workforce_insights`)

- **Dependencies.** Depends on Workforce only. Reads Attendance, Leave and
  Rotation through their read models, and only while each is available.
  Unavailable sources appear as "unavailable", never as zero.
- **Scope.**
  - Site scope comes from `employeeSiteFilter`, so a user sees their own site
    unless they hold company-wide workforce scope.
  - Filters are validated with zod, and a site outside the user's scope is
    refused.
- **Permissions** (CEO and HR get all; Upper Management gets overview and
  calendar):

  | Permission | Covers |
  |---|---|
  | `workforce_insights.overview` | The overview |
  | `.calendar` | The calendar |
  | `.setup` | Setup exceptions |
  | `.staffing.manage` | Staffing thresholds |
  | `.export` | Excel exports |

  Every insights permission except `.staffing.manage` (ordinary configuration)
  is in the confidential-data delegation class, so the IT Manager can't hand
  them out.

### Overview: one classification

Every active employee in scope is classified **once** for the reporting date.
The first rule that applies wins:

1. **Finalized attendance.** Present or half day → *present*; absent; leave;
   rotation; off duty or public holiday; other.
2. **Approved absence covering the date** → *approved leave (planned)* or
   *approved rotation (planned)*.
3. **Enrolled in attendance** → *not marked yet*. This includes drafts.
4. **Otherwise** → *not in attendance*, or *attendance unavailable* when the
   Attendance module is off.

"Expected available" = everyone not confirmed or planned away.

- **Shared by everything.** The donut, department bars, drill-downs and
  exports all use this classification, so they always agree.
- **Overlapping KPIs.** The cards "on approved leave" and "on scheduled
  rotation" may overlap with confirmed attendance. They are separate from
  the exclusive distribution, and labelled as such.
- **Definitions** are returned with the data and shown on the page.

### Rotation figures

- **Approaching eligibility** means within the last quarter of the cycle, as
  of the last accrual run. It uses Rotation's own progress snapshot
  (`rotation_enrollments.progress_units`, written by accrual), so dashboards
  never recompute cycles (P-24).
- **Accrual paused** counts active enrollments while Attendance is
  unavailable.

### Calendar

- **Range and paging.** At most 62 days; employees are paged 50 at a time.
- **Shown:** approved absence with the expected return date, and public
  holidays from Attendance's calendar.
- **Shown only with extra permissions:** pending requests need a
  leave-review permission; finalized attendance needs an attendance-view
  permission. Calendar access alone reveals neither.
- **Never shown:** reasons or documents.
- **Phones** get an agenda list instead of a wide grid.
- **Department staffing** = headcount (placement as of the period start)
  minus approved absence, compared with advisory minimums.

### Staffing thresholds

- **Configuration.** Per site, or per department (P-09). Advisory only and
  audited (`STAFFING_THRESHOLD_CHANGED`). No company figure is seeded.
- **Warning in Leave Review.** For pending requests it warns when approving
  would leave the department or site below its minimum, via
  `staffing.read-model.js`. It never blocks approval.

### Setup exceptions

The setup page lists:
- not enrolled in attendance;
- no rotation policy, or opening balance pending;
- legacy rotation balance not reconciled;
- rotation conflicts after an attendance correction;
- no current allocation for a limited-balance leave category;
- entitlement expiring within 30 days;
- days missing a finalized attendance sheet.

Each item links to the existing workflow that fixes it. Nothing is changed
from this page.

## Exports

Contextual downloads on the Overview carry the same filters:
- **Workforce Insights:** workforce summary and department availability.
- **Attendance:** attendance by department.
- **Leave:** balances, upcoming approved absence, and the new "Upcoming
  leave entitlement expiry" report.
- **Rotation:** balances and upcoming expiry.

All of them go through the existing report definitions, sanitization and
export audit.

## Performance

- **No N+1 queries.** Each aggregate is a fixed number of set-based queries
  over the scope's employee ids (unnest/ANY). The exception is daily-sheet
  submission status, which is per day and capped at 14 days.
- **No caching** of authenticated responses: `Cache-Control: no-store`, and
  the service worker doesn't cache the API.
- **Not yet measured.** Query plans have only been looked at on small
  synthetic datasets (single-digit to tens of employees). Measuring at
  realistic company size is open (T-01).
