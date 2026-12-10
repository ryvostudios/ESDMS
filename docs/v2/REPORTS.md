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

Filled in as built (7B onwards).
