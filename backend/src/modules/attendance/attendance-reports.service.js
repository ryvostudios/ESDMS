import ExcelJS from "exceljs";
import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ForbiddenError, ValidationError } from "../../shared/errors/app-error.js";
import { sanitizeCell, safeExportFilename } from "../../shared/reports/excel-safety.js";
import { formatDateTime } from "../../shared/time/app-timezone.js";
import { readScope } from "./attendance.authorization.js";
import { DATE, addDays, parse } from "./attendance.policy.js";
import { roster } from "./attendance-sheet.service.js";

// Attendance Excel reports (registered in attendance.module.js → reports).
// Built for the future Reports & Exports Center: one function per report,
// one shared workbook layout. Only FINALIZED attendance is reported as
// attendance; drafts are labelled as such where they appear.

export const REPORT_KEYS = ["daily", "monthly-register", "annual-summary", "employee", "department", "corrections", "missing"];
const querySchema = z.object({
  siteId: z.string().uuid(),
  from: DATE,
  to: DATE,
  departmentId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
}).strict();

const CATEGORY_LABEL = { PRESENT: "Present", ABSENT: "Absent", LEAVE: "Leave", ROTATION: "Rotation", OFF_DUTY: "Off duty", PUBLIC_HOLIDAY: "Public holiday", HALF_DAY: "Half day", OTHER: "Other" };
const CATEGORY_FILL = { PRESENT: "FFDDF2E3", ABSENT: "FFF8DADA", LEAVE: "FFDCE6F8", ROTATION: "FFE9E0F7", OFF_DUTY: "FFE6E9EC", PUBLIC_HOLIDAY: "FFD8F0F0", HALF_DAY: "FFFBEBD0", OTHER: "FFF2EAD8" };
const CATEGORIES = Object.keys(CATEGORY_LABEL);
const HEADER_FILL = "FF15191E";

async function branding() {
  const { rows } = await pool.query("SELECT key, value FROM cms_settings WHERE key IN ('document.company_name','company.display_name','company.contact_details')");
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { name: map["document.company_name"] || map["company.display_name"] || "E-Set", contact: map["company.contact_details"] || "" };
}

// Title block + styled header + frozen panes + filter + print layout.
function addSheet(workbook, name, { brand, title, context, columns, freezeColumns = 0 }) {
  const sheet = workbook.addWorksheet(name.slice(0, 31), {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, printTitlesRow: "5:5" },
    headerFooter: { oddFooter: `&L${brand.name}&C${title}&RPage &P of &N` },
  });
  sheet.columns = columns.map((c) => ({ key: c.key, width: c.width ?? 14 }));
  sheet.getCell("A1").value = sanitizeCell(brand.name);
  sheet.getCell("A1").font = { bold: true, size: 14 };
  sheet.getCell("A2").value = sanitizeCell(title);
  sheet.getCell("A2").font = { bold: true, size: 12 };
  sheet.getCell("A3").value = sanitizeCell(context);
  sheet.getCell("A4").value = `Generated ${formatDateTime(new Date())} (${config.appTimezone})${brand.contact ? ` · ${brand.contact}` : ""}`;
  sheet.getCell("A4").font = { italic: true, size: 9, color: { argb: "FF616A74" } };
  const header = sheet.getRow(5);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  header.height = 30;
  sheet.views = [{ state: "frozen", xSplit: freezeColumns, ySplit: 5 }];
  sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: columns.length } };
  return sheet;
}

function addRow(sheet, values) {
  return sheet.addRow(values.map((value) => sanitizeCell(value)));
}

function addLegend(workbook, brand, statuses) {
  const sheet = addSheet(workbook, "Legend", {
    brand, title: "Status legend", context: "Blank day = not recorded or not finalized yet.",
    columns: [{ key: "code", header: "Code", width: 8 }, { key: "label", header: "Status", width: 26 }, { key: "category", header: "Category", width: 18 }, { key: "credit", header: "Credit", width: 10 }],
  });
  for (const s of statuses) {
    const row = addRow(sheet, [s.short_code, s.label, CATEGORY_LABEL[s.category], Number(s.credit)]);
    row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: CATEGORY_FILL[s.category] } };
  }
}

const finalizedRecords = (siteId, from, to, departmentId, employeeId = null) => pool.query(
  `SELECT r.employee_id, r.attendance_date, r.remarks, e.employee_code, e.full_legal_name, d.name AS department_name,
          st.short_code, st.label, st.category, st.credit::float AS credit, s.status AS session_status, mu.full_name AS marked_by
     FROM attendance_records r
     JOIN attendance_sessions s ON s.id = r.session_id
     JOIN employees e ON e.id = r.employee_id
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN attendance_statuses st ON st.id = r.status_id
     LEFT JOIN users mu ON mu.id = r.marked_by_user_id
    WHERE r.site_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR r.department_id = $4) AND ($5::uuid IS NULL OR r.employee_id = $5)
    ORDER BY e.full_legal_name, e.employee_code, r.attendance_date`,
  [siteId, from, to, departmentId, employeeId],
).then((r) => r.rows);

function daysBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function fillCategory(cell, category) {
  if (CATEGORY_FILL[category]) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: CATEGORY_FILL[category] } };
}

const BUILDERS = {
  async daily({ workbook, brand, ctx, siteId, from, departmentId }) {
    const sheet = addSheet(workbook, "Daily attendance", {
      brand, title: `Daily attendance — ${from}`, context: ctx, freezeColumns: 2,
      columns: [{ key: "id", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 20 },
        { key: "status", header: "Status", width: 18 }, { key: "category", header: "Category", width: 16 }, { key: "remarks", header: "Remarks", width: 30 },
        { key: "by", header: "Marked by", width: 20 }, { key: "state", header: "Sheet", width: 12 }],
    });
    const rows = await finalizedRecords(siteId, from, from, departmentId);
    const totals = {};
    for (const r of rows) {
      const row = addRow(sheet, [r.employee_code, r.full_legal_name, r.department_name ?? "", r.label ?? "Unmarked", CATEGORY_LABEL[r.category] ?? "Unmarked", r.remarks ?? "", r.marked_by ?? "", r.session_status === "FINALIZED" ? "Finalized" : "Draft"]);
      fillCategory(row.getCell(4), r.category);
      if (r.session_status === "FINALIZED" && r.category) totals[r.category] = (totals[r.category] ?? 0) + 1;
    }
    return { summary: totals, count: rows.length };
  },

  async "monthly-register"({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const days = daysBetween(from, to);
    const columns = [{ key: "id", header: "Employee ID", width: 13 }, { key: "name", header: "Name", width: 26 }, { key: "dept", header: "Department", width: 16 },
      ...days.map((d) => ({ key: d, header: String(Number(d.slice(8))), width: 4.5 })),
      ...CATEGORIES.map((c) => ({ key: `t_${c}`, header: CATEGORY_LABEL[c], width: 9 })), { key: "credit", header: "Present credit", width: 10 }];
    const sheet = addSheet(workbook, "Register", { brand, title: `Monthly attendance register — ${from.slice(0, 7)}`, context: ctx, columns, freezeColumns: 3 });
    const rows = (await finalizedRecords(siteId, from, to, departmentId)).filter((r) => r.session_status === "FINALIZED" && r.category);
    const byEmployee = new Map();
    for (const r of rows) {
      if (!byEmployee.has(r.employee_id)) byEmployee.set(r.employee_id, { r, days: new Map() });
      byEmployee.get(r.employee_id).days.set(r.attendance_date, r);
    }
    const totals = {};
    for (const { r, days: marks } of byEmployee.values()) {
      const counts = {};
      let credit = 0;
      for (const m of marks.values()) { counts[m.category] = (counts[m.category] ?? 0) + 1; credit += m.credit; }
      const row = addRow(sheet, [r.employee_code, r.full_legal_name, r.department_name ?? "", ...days.map((d) => marks.get(d)?.short_code ?? ""), ...CATEGORIES.map((c) => counts[c] ?? 0), credit]);
      days.forEach((d, i) => { fillCategory(row.getCell(4 + i), marks.get(d)?.category); row.getCell(4 + i).alignment = { horizontal: "center" }; });
      for (const c of CATEGORIES) totals[c] = (totals[c] ?? 0) + (counts[c] ?? 0);
    }
    if (byEmployee.size) {
      const totalRow = addRow(sheet, ["", "Total", "", ...days.map(() => ""), ...CATEGORIES.map((c) => totals[c] ?? 0), ""]);
      totalRow.font = { bold: true };
    }
    return { summary: totals, count: byEmployee.size };
  },

  async "annual-summary"({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const months = [...new Set(daysBetween(from, to).map((d) => d.slice(0, 7)))];
    const sheet = addSheet(workbook, "Annual summary", {
      brand, title: `Annual attendance summary — ${from.slice(0, 4)}`, context: ctx, freezeColumns: 2,
      columns: [{ key: "id", header: "Employee ID", width: 13 }, { key: "name", header: "Name", width: 26 }, { key: "dept", header: "Department", width: 16 },
        ...months.map((m) => ({ key: m, header: `${m} present credit`, width: 11 })), ...CATEGORIES.map((c) => ({ key: c, header: CATEGORY_LABEL[c], width: 9 }))],
    });
    const rows = (await finalizedRecords(siteId, from, to, departmentId)).filter((r) => r.session_status === "FINALIZED" && r.category);
    const byEmployee = new Map();
    for (const r of rows) {
      if (!byEmployee.has(r.employee_id)) byEmployee.set(r.employee_id, { r, months: {}, counts: {} });
      const entry = byEmployee.get(r.employee_id);
      const m = r.attendance_date.slice(0, 7);
      entry.months[m] = (entry.months[m] ?? 0) + r.credit;
      entry.counts[r.category] = (entry.counts[r.category] ?? 0) + 1;
    }
    const totals = {};
    for (const { r, months: credit, counts } of byEmployee.values()) {
      addRow(sheet, [r.employee_code, r.full_legal_name, r.department_name ?? "", ...months.map((m) => credit[m] ?? 0), ...CATEGORIES.map((c) => counts[c] ?? 0)]);
      for (const c of CATEGORIES) totals[c] = (totals[c] ?? 0) + (counts[c] ?? 0);
    }
    return { summary: totals, count: byEmployee.size };
  },

  async employee({ workbook, brand, ctx, siteId, from, to, employeeId }) {
    if (!employeeId) throw new ValidationError("Choose an employee.");
    const sheet = addSheet(workbook, "Employee attendance", {
      brand, title: "Employee attendance", context: ctx, freezeColumns: 1,
      columns: [{ key: "date", header: "Date", width: 12 }, { key: "status", header: "Status", width: 18 }, { key: "category", header: "Category", width: 16 }, { key: "remarks", header: "Remarks", width: 36 }, { key: "state", header: "Sheet", width: 12 }],
    });
    const rows = await pool.query(
      `SELECT r.attendance_date, r.remarks, st.label, st.category, s.status AS session_status, e.employee_code, e.full_legal_name
         FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id JOIN employees e ON e.id = r.employee_id
         LEFT JOIN attendance_statuses st ON st.id = r.status_id
        WHERE r.employee_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR r.site_id = $4)
        ORDER BY r.attendance_date`,
      [employeeId, from, to, siteId],
    ).then((r) => r.rows);
    if (rows[0]) sheet.getCell("A3").value = sanitizeCell(`${ctx} · ${rows[0].full_legal_name} (${rows[0].employee_code})`);
    const totals = {};
    for (const r of rows) {
      const finalized = r.session_status === "FINALIZED";
      const row = addRow(sheet, [r.attendance_date, finalized ? r.label ?? "Unmarked" : "Not finalized", finalized ? CATEGORY_LABEL[r.category] ?? "" : "", finalized ? r.remarks ?? "" : "", finalized ? "Finalized" : "Draft"]);
      if (finalized) { fillCategory(row.getCell(2), r.category); totals[r.category] = (totals[r.category] ?? 0) + 1; }
    }
    return { summary: totals, count: rows.length };
  },

  async department({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const sheet = addSheet(workbook, "By department", {
      brand, title: "Department attendance", context: ctx, freezeColumns: 1,
      columns: [{ key: "dept", header: "Department", width: 24 }, ...CATEGORIES.map((c) => ({ key: c, header: CATEGORY_LABEL[c], width: 11 })), { key: "total", header: "Total", width: 10 }],
    });
    const rows = (await finalizedRecords(siteId, from, to, departmentId)).filter((r) => r.session_status === "FINALIZED" && r.category);
    const byDept = new Map();
    for (const r of rows) {
      const key = r.department_name ?? "No department";
      if (!byDept.has(key)) byDept.set(key, {});
      byDept.get(key)[r.category] = (byDept.get(key)[r.category] ?? 0) + 1;
    }
    const totals = {};
    for (const [dept, counts] of [...byDept.entries()].sort()) {
      addRow(sheet, [dept, ...CATEGORIES.map((c) => counts[c] ?? 0), Object.values(counts).reduce((a, b) => a + b, 0)]);
      for (const c of CATEGORIES) totals[c] = (totals[c] ?? 0) + (counts[c] ?? 0);
    }
    return { summary: totals, count: byDept.size };
  },

  async corrections({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const sheet = addSheet(workbook, "Corrections", {
      brand, title: "Attendance correction history", context: ctx, freezeColumns: 2,
      columns: [{ key: "date", header: "Attendance date", width: 13 }, { key: "name", header: "Employee", width: 26 }, { key: "type", header: "Type", width: 16 },
        { key: "from", header: "From", width: 16 }, { key: "to", header: "To", width: 16 }, { key: "reason", header: "Reason / explanation", width: 40 },
        { key: "state", header: "Outcome", width: 12 }, { key: "by", header: "By", width: 20 }, { key: "when", header: "When", width: 20 }],
    });
    const { rows } = await pool.query(
      `SELECT r.attendance_date, e.full_legal_name, 'Amendment' AS type, fs.label AS from_label, ts.label AS to_label, a.reason, 'Applied' AS outcome, u.full_name AS by_name, a.created_at AS at
         FROM attendance_amendments a JOIN attendance_records r ON r.id = a.record_id JOIN employees e ON e.id = r.employee_id
         LEFT JOIN attendance_statuses fs ON fs.id = a.from_status_id JOIN attendance_statuses ts ON ts.id = a.to_status_id JOIN users u ON u.id = a.amended_by_user_id
        WHERE r.site_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR r.department_id = $4)
       UNION ALL
       SELECT r.attendance_date, e.full_legal_name, 'Employee request', cs.label, rs.label, c.explanation, c.status, rv.full_name, COALESCE(c.decided_at, c.created_at)
         FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id JOIN employees e ON e.id = c.employee_id
         LEFT JOIN attendance_statuses cs ON cs.id = c.current_status_id JOIN attendance_statuses rs ON rs.id = c.requested_status_id LEFT JOIN users rv ON rv.id = c.reviewed_by_user_id
        WHERE r.site_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR r.department_id = $4)
       ORDER BY 1, 9`,
      [siteId, from, to, departmentId],
    );
    for (const r of rows) addRow(sheet, [r.attendance_date, r.full_legal_name, r.type, r.from_label ?? "Unmarked", r.to_label, r.reason, r.outcome, r.by_name ?? "", formatDateTime(r.at)]);
    return { summary: null, count: rows.length };
  },

  async missing({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const sheet = addSheet(workbook, "Missing submissions", {
      brand, title: "Missing attendance submissions", context: ctx,
      columns: [{ key: "date", header: "Date", width: 13 }, { key: "expected", header: "Employees expected", width: 18 }, { key: "state", header: "Sheet", width: 16 }],
    });
    const sessions = new Map((await pool.query("SELECT attendance_date, status FROM attendance_sessions WHERE site_id = $1 AND attendance_date BETWEEN $2::date AND $3::date", [siteId, from, to])).rows.map((s) => [s.attendance_date, s.status]));
    let count = 0;
    for (const day of daysBetween(from, to)) {
      if (sessions.get(day) === "FINALIZED") continue;
      const expected = (await roster(siteId, day, departmentId ?? null)).length;
      if (!expected) continue;
      addRow(sheet, [day, expected, sessions.get(day) === "DRAFT" ? "Draft" : "Not started"]);
      count += 1;
    }
    return { summary: null, count };
  },
};

export async function buildReport(actor, key, query) {
  if (!REPORT_KEYS.includes(key)) throw new ValidationError("Unknown report.");
  const input = parse(querySchema, query);
  if (input.to < input.from || input.to > addDays(input.from, 366)) throw new ValidationError("Choose a period of at most one year.");
  // Employees may export only their own attendance; everything else needs
  // attendance.export within the caller's site/department scope.
  const ownReport = key === "employee" && actor.employeeId && input.employeeId === actor.employeeId && actor.permissions.has("attendance.self.view");
  let departmentId = input.departmentId ?? null;
  if (!ownReport) {
    if (!actor.permissions.has("attendance.export")) throw new ForbiddenError();
    const scope = readScope(actor, input.siteId);
    if (scope.departmentId) departmentId = scope.departmentId;
  }
  const brand = await branding();
  const site = (await pool.query("SELECT name FROM sites WHERE id = $1", [input.siteId])).rows[0]?.name ?? "Site";
  const dept = departmentId ? (await pool.query("SELECT name FROM departments WHERE id = $1", [departmentId])).rows[0]?.name : null;
  const ctx = `${site}${dept ? ` · ${dept}` : " · all departments"} · ${input.from} to ${input.to}`;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = brand.name;
  workbook.created = new Date();
  const statuses = (await pool.query("SELECT short_code, label, category, credit FROM attendance_statuses ORDER BY sort_order, label")).rows;
  const result = await BUILDERS[key]({ workbook, brand, ctx, siteId: ownReport ? null : input.siteId, from: input.from, to: input.to, departmentId, employeeId: input.employeeId });
  if (result.summary) {
    const summary = addSheet(workbook, "Summary", {
      brand, title: "Summary", context: ctx,
      columns: [{ key: "category", header: "Category", width: 20 }, { key: "count", header: "Days recorded (finalized)", width: 24 }],
    });
    for (const c of CATEGORIES) addRow(summary, [CATEGORY_LABEL[c], result.summary[c] ?? 0]);
  }
  addLegend(workbook, brand, statuses);
  await recordGovernanceAudit(pool, {
    actorUserId: actor.id, action: "WORKFORCE_EXPORT_GENERATED",
    metadata: { module: "attendance", report: key, siteId: input.siteId, from: input.from, to: input.to, departmentId, own: Boolean(ownReport), rows: result.count },
  });
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: safeExportFilename(`attendance_${key.replace(/-/g, "_")}`, "xlsx") };
}
