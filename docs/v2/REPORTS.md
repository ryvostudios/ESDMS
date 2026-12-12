# Reports & Exports (V2 Phase 7)

Decisions are recorded as V2-ADR-014. This document is the report
inventory and the contract for module report providers.

## 1. Phase 7A audit: what existed

Every Excel export already present when Phase 7 started. All of them are
synchronous (built in memory and sent, never stored), and all of them record
a governance audit row.

| Existing endpoint | Owner | Reports | Filters | Permission and scope | Sensitive fields | Workbook | Tests |
|---|---|---|---|---|---|---|---|
| `GET /reports/workforce/employee-master.xlsx` | workforce | Employee master | none (own site, or all sites with `workforce.all_sites`) | `employees.view` + `workforce.reports.view` + `workforce.export` | Current compensation, only with `compensation.export` (column not selected otherwise) | Plain sheet, bold header | `workforce-reports.test.js` |
| `GET /reports/workforce/:key.xlsx` | workforce | 18 catalogue reports: active, former, by site/department/position/employment type, joining date, assignment history, profile completion, missing data, missing documents¹, expiring documents¹, rotation balance², rotation ledger², leave history³, compensation⁴, contract metadata⁵, custom fields | `siteId`, `from`, `to`, `withinDays` | as above, plus ¹`employee_documents.view` ²`rotation.view` ³`leave.approve` ⁴`compensation.export` ⁵`contract.view` | Compensation, contract metadata | Generic sheet from rows (column names from SQL) | `workforce-reports.test.js` |
| `POST /reports/workforce/bulk-files.zip` | workforce | Employee document ZIP | `siteId`, `employeeIds` (≤250), `includeContracts` | `employee_documents.bulk_export` + `download` + `workforce.export` | Private documents (explicit request, integrity-checked, 1,000 files / 500 MB caps) | ZIP stream | `workforce-reports.test.js` |
| `GET /reports/procurement/:dataset.xlsx` | procurement | demand history, IPO history, procurement history, delivery challan history, receiving history, traceability | `siteId`, `departmentId`, `from`, `to`, `status`, `reference` | `procurement.export`; site/department scope; price columns only with `procurement.view_prices`/`pricing`/`purchase` (not selected otherwise); 50,000-row cap | Prices, totals | Typed columns (money, quantity, datetime), plain header | `procurement-exports.test.js`, `price-visibility-scope`, `procurement-security-sweep`, `receiving-admin-history` |
| `GET /attendance/reports/:key` | attendance | daily, monthly register, annual summary, employee, department, corrections, missing submissions | `siteId` (required), `from`, `to` (≤ 1 year), `departmentId`, `employeeId` | `attendance.export` within read scope; own `employee` report with `attendance.self.view` | Remarks, correction explanations | Shared layout (title block, frozen header, filter, landscape print, legend) | `attendance-reports.test.js` |
| `GET /leave/reports/:key` | leave | requests, decisions, balances, allocation, consumption, upcoming, expiring, opening/adjustments, employee | `siteId`, `departmentId`, `employeeId`, `leaveTypeId`, `kind`, `status`, `from`, `to` | `leave.export` (site scope); own `employee` with `leave.self.view` | None (reasons, messages, notes never exported) | Shared `tableReport` | `leave-requests.test.js` |
| `GET /rotation/reports/:key` | rotation | balances, accrual, consumption, expiring, expired, opening/adjustments, employee | `siteId`, `departmentId`, `employeeId`, `from`, `to` | `rotation.export`; own `employee` with `rotation.self.view` | None | Shared `tableReport` | `rotation-entitlements.test.js` |
| `GET /workforce-insights/reports/:key` | workforce_insights | workforce summary, department availability | overview filters (site, department, date) | `workforce_insights.export` | Absence type and dates (no reasons) | Shared `tableReport` | `dashboards.test.js` |

Official documents (gate pass, IPO, delivery challan and demand PDFs) are
issued documents, not reports, and are out of Phase 7's scope.

**Not exportable before Phase 7:** gate pass registers, fleet (drivers,
vehicles), the material catalogue, administration (users, roles,
permissions, overrides, modules, audit), notifications and announcements.
The document expiry endpoint returns JSON only.

### Gaps found

- **No central discovery.** Each module had its own catalogue endpoint and
  page; manifests listed report ids only partly (workforce and procurement
  declared one umbrella id each).
- **Inconsistent formatting.** Workforce and Procurement wrote plain sheets
  (no title, period, filters, frozen panes, print setup); some dates were
  written as text.
- **Monthly register:** only employees with finalized records appeared;
  there was no "Unmarked" total, no distinction for days outside employment
  or eligibility, and no department summary.
- **No combined workbook or ZIP, export history or saved configurations.**
- **Self-service reports** were spread across module pages.


## 2. Architecture

```
Module (owns data, rules, authorization)        Reports & Exports Center (orchestration only)
<module>-reports.service.js  render*(actor, ..., workbook)
<module>.reports.js          providers[] ─────────► shared/reports/registry.js   (validated at start-up)
                                                    shared/reports/filters.js    (declared filters, presets)
                                                    shared/reports/workbook.js   (layout, types, safety)
                                                    shared/reports/center.service.js
                                                      catalog · options · runExport · history · saved
existing module endpoint ── render + audit ──► file  /api/v1/report-center (moduleGate "report_center")
```

- **The center never reads business tables.** Each report is a provider
  that a module registers in trusted code. The provider calls the module's
  own render function or service, so scope, DENY, site isolation, hidden
  document types and price redaction are enforced where they always were.
- **Module endpoints keep working.** Every existing contextual export calls
  the same render function. Disabling the center (`report_center`) stops
  discovery, combined exports, history and saved selections only.
- **109 reports are registered** across 14 categories (counts in §6).

## 3. Registering a report (provider contract)

Add `<module>.reports.js` exporting `providers`, and one import line in
`shared/reports/registry.js`:

```js
{
  id: "leave.balances",                 // <module id>.<key>, unique
  module: "leave",                      // an implemented module
  category: "LEAVE",                    // registry CATEGORIES ("MY" = self-service)
  title: "Leave balances by category",  // plain English, shown to users
  description: "…",
  confidentiality: "CONFIDENTIAL",      // INTERNAL | CONFIDENTIAL | RESTRICTED
  permissions: ["leave.export"],        // any one of these…
  requires: ["employees.view"],         // …and all of these (optional)
  self: false,                          // true: runs only for the signed-in employee
  scopes: ["site", "department"],       // documentation of what render enforces
  filters: {                            // only these are accepted
    siteId: {}, departmentId: {}, employeeId: { required: true },
    status: { values: [...], labels: {...} },
    period: { default: "CURRENT_YEAR", presets: [...], maxDays: 731, allowAll: false },
  },
  render: async (actor, filters, { workbook }) => ({ count }),
}
```

- **Validated at start-up:** unique id, id prefixed by its module, an
  implemented module, a known category and confidentiality, permission code
  format, known filter kinds, and no `employeeId` on self-service reports.
  A broken definition stops the server from starting instead of failing at
  download time. Nothing can be uploaded or written as SQL by users.
- **Filters** (`filters.js`): site, department, employee, employment type,
  leave category, rotation policy, catalogue category, status, kind, date,
  search, and period presets (today, yesterday, this/last week, this/last
  month, this/last year, next 30/90 days, custom, all where allowed).
  Presets resolve in the company timezone; weeks start on Monday.
- **Refused, never silently changed:** unknown filters, periods longer than
  the report allows, and selections outside the user's scope (403).
- **Render rules:**
  - authorize and scope before reading rows;
  - fetch at most `MAX_ROWS + 1` and call `assertRowLimit` (50,000);
  - use `tableReport` / `addSheet`;
  - never compute balances outside the module's ledger services.

## 4. Workbook standard (`workbook.js`)

- **Title block:** company name (CMS branding), report title, context
  (period, site, department) and a generated line with timezone, report
  identifier and confidentiality.
- **Table:** styled header on row 5, repeated when printing; frozen header
  and identifying columns; auto filter.
- **Print:** landscape A4 fitted to width (portrait for summaries), with a
  footer naming company, report and page.
- **Real cell types:** dates, date-times, numbers, days, money and percent
  have Excel formats; nothing is pre-formatted text.
- **Extra sheets:** Summary with totals; Legend whenever colour is used
  (colours always repeat a text code); an About sheet listing report,
  identifier, description, filters, confidentiality, rows, time and export
  reference.
- **Safety:**
  - every string passes `sanitizeCell` (formula injection);
  - no formulas, macros, external links, comments, hidden sheets or hidden
    columns;
  - workbook properties carry only the company name.
- **Monthly attendance register:**
  - employees as rows and every date of the period (28–31 days) as columns,
    with weekday and holiday headers;
  - built from the daily roster, so a day the person wasn't expected
    (before joining, after separation, not enrolled, or placed elsewhere) is
    `·`, while an expected day with no finalized record is blank and counted
    as Unmarked;
  - nothing missing is ever counted as Absent;
  - Summary, Attendance Register, Department Summary and Status Legend
    sheets.

## 5. Exports, history and limits

- **Formats:**
  - XLSX (one report);
  - COMBINED (one workbook with a Contents sheet; each report's sheets are
    numbered `1. …`, names unique and Excel-safe);
  - ZIP (one workbook per report plus `manifest.json` with report ids,
    filters, rows, byte sizes and SHA-256 checksums). Entry names are built
    from the number and report id only, never from user input.
- **All or nothing:** every selected report is checked (exists, allowed,
  module available, filters valid) before anything is generated. One
  failure refuses the whole request with per-report reasons, recorded in
  history as REJECTED. A failure during generation records FAILED. No
  partial files are ever produced.
- **No stored files.** Files are generated in memory and sent with
  `Cache-Control: private, no-store`.
  - `report_exports` keeps metadata only: requested reports and filters
    (with resolved dates), status, row counts, size and times.
  - "Download again" regenerates from that request under the user's
    current permissions and module states, so history can never bypass
    access. There are no download links to expire and no temporary files to
    clean up.
- **Who sees history:** users see their own; `report_center.audit` (CEO,
  IT Manager) sees everyone's metadata. Every export writes a
  `REPORT_EXPORTED` governance audit row (reports, confidentiality, filters,
  rows, never contents). Module endpoints keep their existing audit actions.
- **Saved selections** (`report_saved_configs`) store report ids, filters and
  format only. They're validated when saved and every time they're used, and
  archived rather than deleted.
- **Limits:**
  - 10 reports per export;
  - 50,000 rows per provider query (100,000 per report overall);
  - 60 MB per file;
  - one running export per user and three at a time server-wide (HTTP 429
    otherwise);
  - bounded periods per report.
- **Module lifecycle:**
  - DISABLED or MAINTENANCE modules' reports disappear from the catalogue
    and are refused;
  - READ_ONLY modules keep their historical reports;
  - other modules' reports are unaffected;
  - nothing is deleted.

## 6. Registered reports

| Category | Reports |
|---|---|
| My reports (11) | attendance history, monthly attendance summary, leave requests, leave balances, upcoming approved absence, leave opening/adjustments, rotation balance, rotation history, rotation opening/adjustments, employment record, documents |
| Workforce (19) | master register, active, inactive/separated, by site, department, position, employment type, joining and separation history, joining dates, assignment history, directory, profile completion, missing profile data, document register, missing documents, expiring documents, contracts, compensation (Restricted), custom fields |
| Attendance (9) | daily, monthly register, annual summary, individual employee, department, site by date, corrections, missing submissions, eligibility records |
| Leave (12) | request register, approval history, status summary, balances, allocation history, consumption, reserved, expiring, expired, upcoming approved leave, opening/adjustments, employee history |
| Rotation (12) | balances, accrual, consumption, reserved, expiring, expired, policy assignments, opening/adjustments, accrual exceptions, legacy reconciliation, employee history, upcoming scheduled rotations (provided by Leave) |
| Workforce insights (8) | availability summary, status distribution, department staffing, upcoming absences, expected returns, staffing warnings, calendar, setup exceptions |
| Gate Pass (8) | register, pending, approved, vehicle exits, vehicle returns, completed history, outstanding returns (days overdue), evidence references (no files) |
| Fleet (2) | drivers (no CNIC or phone), vehicles |
| Material management (2) | department catalogue, company catalogue |
| Procurement (5) | demand register with line decisions, IPO register and lines, purchasing and pending purchasing (price access only), completed procurement traceability, demand approval history |
| Receiving (3) | delivery challans, receiving register (partial quantities, discrepancies, fallback custody, confirmations; not stock), outstanding receiving |
| Administration (9) | user accounts, role assignments, roles, role permissions, permission catalogue, effective permissions, overrides, module configuration, integration states |
| Security and audit (2) | governance audit history, module lifecycle history |
| Notifications (3) | delivery activity (metadata), failed jobs, announcements |

**Not built, and why:**
- **Fleet maintenance, fuel and utilization:** the Fleet module doesn't
  collect them. Vehicle movements are in the Gate Pass reports.
- **Stock and inventory:** a future Inventory module; receiving reports are
  not stock.

Phase 9 adds three providers to the original 105 definitions:

| Report | Records and access |
|---|---|
| `procurement.pricing-revisions` | Recorded pricing versions, authors, submission dates, estimates, latest visible estimates and final decision references. Draft prices require pricing authority. Export and a price capability are both required. |
| `procurement.previous-price-comparison` | Latest visible estimates against the authoritative latest finalized purchase as of export time. Differences and changes use the shared exact decimal comparison. Missing prior values stay blank. Export and a price capability are both required. |
| `material_demand.carry-forward-allocations` | Active and released allocation records with the source's current availability from the carry-forward repository. Available quantity refers to carry-forward demand. No financial fields are queried. |

The new reports use site, department, period and search filters. The tests in
`carry-forward.test.js` verify real synthetic workflow values and
`report-center.test.js` verifies denial without price authority. Native Excel
inspection remains tracked as T-05.

**Not registered centrally:** Workforce's legacy "rotation balance", "rotation
ledger" and "leave history" catalogue entries duplicate the Rotation and
Leave reports. They stay on `/reports/workforce` for compatibility.

## 7. Phase 8 management archives (built in Phase 8; BACKUP.md §6, §9–§10)

- **How:** a scheduled archive must call `runExport(actor, { format: "ZIP",
  reports }, { trigger: "ARCHIVE" })` with an explicit service actor. That
  actor's permissions and site scope are defined and approved for the
  archive. The job never borrows a user's session, and never gets
  unrestricted permissions just because it runs in the background.
- **What it produces:** the ZIP manifest (ids, filters, rows, checksums,
  export reference) is the archive index. History records
  `trigger = ARCHIVE`.
- **Separate things:**
  - employee report downloads;
  - authorized management archives (report collections);
  - encrypted disaster-recovery backups (PostgreSQL plus private files,
    with restore testing).

  A set of Excel reports is not a recoverable backup.

## 8. Performance (7H, synthetic)

`npm test -- test/perf/synthetic-load.perf.js`: 2,000 employees, 120,000
attendance records, 3,000 gate passes, isolated test cluster, laptop, one
run each.

| Export | Seconds | Size | Rows |
|---|---|---|---|
| Monthly attendance register (1 month) | 1.27 | 247 KB | 2,000 |
| Annual attendance summary | 0.41 | 137 KB | 2,000 |
| Leave request register | 0.07 | 54 KB | 1,100 |
| Employee master | 0.10 | 86 KB | 2,000 |
| Gate pass register | 0.19 | 182 KB | 3,000 |
| Combined workbook (5 reports) | 1.39 | 419 KB | 7,100 |
| ZIP (5 reports) | 1.44 | 162 KB | 7,100 |

- **Memory:** heap movement per export stayed within about ±200 MB (GC
  noise dominates). The test process's RSS reached about 650 MB, including
  the seeded dataset.
- **No queue needed:** synchronous generation is well inside request
  limits at this size. The per-user and server-wide concurrency limits bound
  memory.
- **Revisit** (durable background exports on the Phase 6 job runner) if
  real data grows beyond tens of thousands of rows per report. These are
  synthetic laptop numbers, not production claims.


Phase 9 follow-up adds `backup.activity` to the original 105 plus three
procurement providers (109 total). This administrative metadata export requires
both `backup.audit.view` and `backup.view`. It excludes keys, destination/storage
paths, error payloads and recovery contents, and uses the same complete-data
recovery-point predicate as status, retention and warnings. It grants no archive
or employee/business-data entitlement. Registry/workbook authorization tests
exercise the provider alongside all existing registered reports.
