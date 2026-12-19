import ExcelJS from "exceljs";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { NotFoundError } from "../../shared/errors/app-error.js";
import { safeExportFilename } from "../../shared/reports/excel-safety.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { DEFINITIONS, classify, overview } from "./overview.service.js";

// Workforce summary exports (registered in the manifest for Phase 7). They
// use exactly the overview's classification and the caller's filters.
export const INSIGHT_REPORTS = [
  { key: "summary", title: "Workforce summary" },
  { key: "departments", title: "Department availability" },
  { key: "distribution", title: "Workforce status distribution" },
];
const LABEL = { present: "Present (confirmed)", absent: "Absent (confirmed)", on_leave: "On leave (confirmed)", on_rotation: "On rotation (confirmed)", off_duty: "Off duty / holiday (confirmed)",
  other: "Other (confirmed)", planned_leave: "Approved leave (planned)", planned_rotation: "Approved rotation (planned)", unmarked: "Not marked yet", not_enrolled: "Not enrolled in attendance", unknown: "Attendance unavailable" };
const FILL = { present: "FFDDF2E3", absent: "FFF8DADA", on_leave: "FFDCE6F8", planned_leave: "FFDCE6F8", on_rotation: "FFE9E0F7", planned_rotation: "FFE9E0F7", off_duty: "FFE6E9EC", unmarked: "FFFBEBD0" };

// Renders into `workbook` (module endpoint and the Reports & Exports Center).
export async function renderInsightReport(actor, key, query, workbook) {
  const meta = INSIGHT_REPORTS.find((r) => r.key === key);
  if (!meta) throw new NotFoundError("Report not found.");
  const { f, siteId, date, people } = await classify(actor, query, "workforce_insights.export");
  let built;
  if (key === "summary") {
    built = {
      columns: [{ key: "code", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "site", header: "Site", width: 18 }, { key: "dept", header: "Department", width: 20 },
        { key: "status", header: "Status", width: 26, fill: (r) => FILL[r.bucket] }, { key: "absence", header: "Approved absence", width: 22 }, { key: "back", header: "Expected back", width: 14, date: true }],
      rows: people.map((p) => ({ code: p.employee_code, name: p.full_legal_name, site: p.site_name, dept: p.department_name, bucket: p.bucket, status: LABEL[p.bucket],
        absence: p.absence ? `${p.absence.leave_type_name}: ${p.absence.start_date} – ${p.absence.end_date}` : "",
        back: p.absence ? new Date(Date.parse(`${p.absence.end_date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : null })),
      summary: Object.entries(LABEL).map(([k, v]) => [v, people.filter((p) => p.bucket === k).length]),
      legend: Object.entries(LABEL).map(([k, v]) => [v, DEFINITIONS[k], FILL[k]]),
    };
  } else if (key === "distribution") {
    built = {
      columns: [{ key: "status", header: "Status", width: 32, fill: (r) => FILL[r.bucket] }, { key: "n", header: "Employees", total: true, type: "number" },
        { key: "share", header: "Share", type: "percent" }, { key: "definition", header: "Definition", width: 70 }],
      rows: Object.entries(LABEL).map(([k, v]) => {
        const n = people.filter((p) => p.bucket === k).length;
        return { bucket: k, status: v, n, share: people.length ? n / people.length : 0, definition: DEFINITIONS[k] };
      }),
      summary: [["Employees (each counted once)", people.length]], freezeColumns: 1,
    };
  } else {
    const o = await overview(actor, { ...f, siteId: siteId ?? undefined, bucket: undefined, date });
    built = {
      columns: [{ key: "department", header: "Department", width: 26 }, { key: "total", header: "Employees", total: true }, { key: "available", header: "Expected available", total: true },
        { key: "away", header: "Away (confirmed or planned)", total: true }, { key: "unmarked", header: "Not marked yet", total: true }, { key: "minimum", header: "Advisory minimum" },
        { key: "flag", header: "Staffing", width: 16, fill: (r) => (r.flag ? "FFF8DADA" : null) }],
      rows: o.departments.map((d) => ({ ...d, minimum: d.minimum ?? "", flag: d.shortage ? "Below minimum" : "" })),
      summary: [["Expected available", o.summary.expectedAvailable], ["Employees", o.summary.totalActive]],
      legend: [["Expected available", DEFINITIONS.expected_available], ["Below minimum", "Fewer expected available than the advisory minimum (warning only)", "FFF8DADA"]],
    };
  }
  tableReport(workbook, { brand: await branding(), title: meta.title, context: `Date ${date}${siteId ? "" : " · all sites in scope"}`, freezeColumns: 2, ...built });
  return { count: built.rows.length, metadata: { module: "workforce_insights", report: key, siteId, departmentId: f.departmentId ?? null, date, rows: built.rows.length } };
}

export async function buildInsightReport(actor, key, query) {
  const workbook = new ExcelJS.Workbook();
  const { metadata } = await renderInsightReport(actor, key, query, workbook);
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "WORKFORCE_EXPORT_GENERATED", metadata });
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: safeExportFilename(`workforce_${key}`, "xlsx") };
}
