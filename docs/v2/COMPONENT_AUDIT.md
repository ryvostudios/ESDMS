# Component registration and lifecycle audit

Registry snapshot generated from current trusted manifests and provider registries on 2026-12-11. Counts identify integration declarations, not proof that every business workflow was exercised.

| Module | Status / protected | Dependencies | API prefixes | Navigation | Widgets | Actions | Events | Reports | Configuration |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| authentication | implemented / always on | none | 2 | 0 | 0 | 0 | 3 | 0 | none |
| access_governance | implemented / always on | authentication | 3 | 1 | 0 | 1 | 0 | 7 | users, roles |
| organization | implemented / always on | none | 2 | 0 | 0 | 0 | 0 | 0 | organization |
| system_administration | implemented / always on | access_governance | 2 | 1 | 2 | 0 | 0 | 4 | permissions, branding, content, help, integrations, audit, system, modules |
| notifications | implemented / always on | none | 3 | 0 | 2 | 2 | 2 | 3 | none |
| workforce | implemented | none | 10 | 5 | 2 | 0 | 3 | 21 | workforce |
| leave | implemented | workforce | 4 | 2 | 2 | 3 | 17 | 17 | leave-types |
| rotation | implemented | workforce | 4 | 1 | 1 | 1 | 1 | 14 | rotation-policies |
| attendance | implemented | workforce | 1 | 2 | 2 | 2 | 6 | 11 | attendance-settings |
| workforce_insights | implemented | workforce | 1 | 3 | 3 | 1 | 0 | 8 | staffing-thresholds |
| fleet | implemented | none | 2 | 2 | 0 | 0 | 0 | 2 | none |
| gate_pass | implemented | fleet | 1 | 4 | 2 | 2 | 5 | 8 | none |
| material_catalog | implemented | none | 1 | 1 | 0 | 0 | 0 | 2 | none |
| material_demand | implemented | material_catalog, ipo | 1 | 1 | 1 | 2 | 4 | 2 | none |
| procurement | implemented | material_demand | 2 | 2 | 1 | 1 | 1 | 8 | none |
| ipo | implemented | procurement, material_demand | 1 | 1 | 0 | 1 | 3 | 0 | none |
| delivery_challan | implemented | ipo | 1 | 1 | 0 | 0 | 1 | 0 | none |
| receiving | implemented | delivery_challan | 1 | 1 | 1 | 2 | 4 | 1 | none |
| report_center | implemented | none | 1 | 1 | 0 | 0 | 0 | 0 | none |
| backup | implemented | none | 1 | 1 | 0 | 4 | 7 | 1 | none |
| inventory | planned | receiving | 0 | 0 | 0 | 0 | 0 | 0 | none |
| maintenance | planned | none | 0 | 0 | 0 | 0 | 0 | 0 | none |
| hse | planned | none | 0 | 0 | 0 | 0 | 0 | 0 | none |
| it_helpdesk | planned | none | 0 | 0 | 0 | 0 | 0 | 0 | none |

20 implemented components, 4 planned, 5 protected. 109 registered reports, 22 Action Center providers and 57 event definitions.

## Lifecycle evidence and ownership

| Boundary | Independently exercised evidence |
|---|---|
| Manifest and mount ownership | `module-lifecycle.test.js` checks every permission prefix has one owner and every declared business mount has the matching gate. |
| Existing sessions / direct APIs | Same authenticated cookies receive current company/site restrictions without signing in again. Disabled/maintenance refuse reads and writes; read-only reads succeed and writes return 409/MODULE_READ_ONLY. |
| Gate Pass isolation | Gate Pass maintenance and site disable/re-enable preserve Workforce, Fleet and Demand access; records return intact. Fleet is an explicit real dependency. |
| Attendance ↔ Rotation | Accrual pauses with pending subjects retained and earned lots unchanged; re-enable reconciles once. Correction and duplicate-event tests retain accounting invariants. |
| Leave isolation | New disabled/maintenance/read-only cases preserve Rotation, Attendance and employee reads. Rotation's own unavailable tests preserve Leave/Attendance. |
| Insights isolation | Analytics restrictions preserve employee, attendance and rotation APIs. Insights owns aggregation and staffing configuration, not employee records. |
| Report Center isolation | Center restrictions leave contextual module report discovery/download tests operational. Providers own their data queries and scope. |
| Backup isolation | Backup restrictions preserve employee/attendance/rotation reads, notification retrieval, independent announcement processing and operational private file save/read. Essential recovery is separate offline tooling. |
| Purchasing chain | Declared catalogue→demand/pricing/IPO→challan→receiving dependencies include genuine cycles. Plan/apply tests reject incoherent changes and accept explicit coordinated batches. No silent cascade. |
| In-progress records | Turning off refuses pending operations declared by manifests. Read-only/maintenance retain data. Existing tests distinguish transition validation from direct gate fixtures. |
| Pending jobs | Unavailable entity jobs remain queued; independent jobs continue. Scheduler ticks/worker leases and idempotency have targeted regressions. |

The expanded module-state/backup-memory command passed 15/15. Other detailed
accounting cases are in `rotation-entitlements.test.js`, `leave-requests.test.js`,
`entitlement-lifecycle.test.js`, `attendance.test.js`, `report-center.test.js` and
purchasing/receiving concurrency tests. The final complete backend regression passed 1,044/1,044, including these
lifecycle, accounting and authorization cases.

Module-owned configuration appears in manifests or existing platform settings;
zero widgets/actions/reports in the table is appropriate where a component has
no corresponding user task. IPO/DC operational records are represented by the
Procurement report providers and Receiving provider, reusing authoritative
repositories/services. Shared entitlement ledger and document storage are
platform interfaces. Cross-module readers use documented read models; callers
do not gain ownership of another component's mutation rules.

No fake operational module was added. New Company Mail, Calendar, Company Files,
OneDrive/SharePoint workspace, Inventory and Help Desk components follow
`COMPONENT_DEVELOPMENT.md`: stable manifest, own permissions/data, gated routes,
provider registration and lifecycle tests. Current OneDrive backup integration
is not an employee file workspace. No Microsoft mailbox scope was requested.
