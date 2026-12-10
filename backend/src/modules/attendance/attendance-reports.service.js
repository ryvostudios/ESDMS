import ExcelJS from "exceljs";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ForbiddenError, ValidationError } from "../../shared/errors/app-error.js";
import { sanitizeCell, safeExportFilename } from "../../shared/reports/excel-safety.js";
import { formatDateTime } from "../../shared/time/app-timezone.js";
import { addRow, addSheet, branding, fill } from "../../shared/reports/workbook.js";
import { readScope } from "./attendance.authorization.js";
import { DATE, addDays, holidays, parse, today as companyToday } from "./attendance.policy.js";
import { roster } from "./attendance-sheet.service.js";

// Attendance Excel reports (registered in attendance.module.js → reports).
// Built for the future Reports & Exports Center: one function per report,
// one shared workbook layout. Only FINALIZED attendance is reported as
// attendance; drafts are labelled as such where they appear.

export const REPORT_KEYS = ["daily", "monthly-register", "annual-summary", "employee", "department", "site", "corrections", "missing", "eligibility"];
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
function addLegend(workbook, brand, statuses, extra = []) {
  const sheet = addSheet(workbook, "Status Legend", {
    brand, title: "Status legend", context: "Each day shows the status code; colours repeat the code and are never the only signal.", orientation: "portrait",
    columns: [{ key: "code", header: "Code", width: 8 }, { key: "label", header: "Status", width: 26 }, { key: "category", header: "Category", width: 18 }, { key: "credit", header: "Credit", width: 10 }],
  });
  for (const s of statuses) {
    const row = addRow(sheet, [s.short_code, s.label, CATEGORY_LABEL[s.category], Number(s.credit)]);
    row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: CATEGORY_FILL[s.category] } };
  }
  for (const [code, meaning, argb] of extra) {
    const row = addRow(sheet, [code, meaning, "", ""]);
    if (argb) fill(row.getCell(1), argb);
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

  // Employees as rows, every date of the period as columns. Built from the
  // roster (placement, employment and eligibility on each day), so a day
  // the person wasn't expected is marked as such and never confused with an
  // unmarked day; only FINALIZED records count; nothing missing is treated
  // as absent. Future days are left blank and uncounted.
  async "monthly-register"({ workbook, brand, ctx, siteId, from, to, departmentId, today }) {
    const days = daysBetween(from, to);
    const expectedByDay = new Map();
    const people = new Map();
    for (const day of days) {
      const list = day <= today ? await roster(siteId, day, departmentId ?? null) : [];
      expectedByDay.set(day, new Set(list.map((e) => e.employee_id)));
      for (const e of list) people.set(e.employee_id, { code: e.employee_code, name: e.full_legal_name, dept: e.department_name ?? "", position: e.position_name ?? "" });
    }
    const records = (await finalizedRecords(siteId, from, to, departmentId)).filter((r) => r.session_status === "FINALIZED" && r.category);
    const marks = new Map();
    for (const r of records) {
      if (!people.has(r.employee_id)) people.set(r.employee_id, { code: r.employee_code, name: r.full_legal_name, dept: r.department_name ?? "", position: "" });
      if (!marks.has(r.employee_id)) marks.set(r.employee_id, new Map());
      marks.get(r.employee_id).set(r.attendance_date, r);
    }
    const holidaySet = new Map((await holidays(siteId, from, to)).map((h) => [h.holiday_date, h.name]));
    const weekday = (d) => ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"][new Date(`${d}T00:00:00Z`).getUTCDay()];
    const columns = [{ key: "id", header: "Employee ID", width: 13 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 16 }, { key: "pos", header: "Position", width: 16 },
      ...days.map((d) => ({ key: d, header: `${Number(d.slice(8))}\n${weekday(d)}`, width: 4.6 })),
      ...CATEGORIES.map((c) => ({ key: `t_${c}`, header: CATEGORY_LABEL[c], width: 9 })),
      { key: "unmarked", header: "Unmarked", width: 10 }, { key: "outside", header: "Not expected", width: 10 }, { key: "credit", header: "Present credit", width: 10 }];
    const sheet = addSheet(workbook, "Attendance Register", { brand, title: `Monthly attendance register — ${from.slice(0, 7)}`, context: ctx, columns, freezeColumns: 4 });
    days.forEach((d, i) => { if (holidaySet.has(d)) fill(sheet.getRow(5).getCell(5 + i), "FF1F6F6F"); });
    const totals = { unmarked: 0, outside: 0, credit: 0 };
    const byDept = new Map();
    const sorted = [...people.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name) || a[1].code.localeCompare(b[1].code));
    for (const [employeeId, p] of sorted) {
      const counts = {};
      let unmarked = 0; let outside = 0; let credit = 0;
      const cells = days.map((d) => {
        const m = marks.get(employeeId)?.get(d);
        if (m) { counts[m.category] = (counts[m.category] ?? 0) + 1; credit += m.credit; return m.short_code ?? "?"; }
        if (d > today) return "";
        if (expectedByDay.get(d).has(employeeId)) { unmarked += 1; return ""; }
        outside += 1; return "·";
      });
      const row = sheet.addRow([sanitizeCell(p.code), sanitizeCell(p.name), sanitizeCell(p.dept), sanitizeCell(p.position), ...cells, ...CATEGORIES.map((c) => counts[c] ?? 0), unmarked, outside, credit]);
      days.forEach((d, i) => {
        const cell = row.getCell(5 + i);
        cell.alignment = { horizontal: "center" };
        const m = marks.get(employeeId)?.get(d);
        if (m) fillCategory(cell, m.category);
        else if (cells[i] === "·") fill(cell, "FFF4F5F6");
        else if (d <= today) fill(cell, "FFFFF4D6");
      });
      for (const c of CATEGORIES) totals[c] = (totals[c] ?? 0) + (counts[c] ?? 0);
      totals.unmarked += unmarked; totals.outside += outside; totals.credit += credit;
      const dk = p.dept || "No department";
      if (!byDept.has(dk)) byDept.set(dk, { employees: 0, unmarked: 0, credit: 0 });
      const dv = byDept.get(dk);
      dv.employees += 1; dv.unmarked += unmarked; dv.credit += credit;
      for (const c of CATEGORIES) dv[c] = (dv[c] ?? 0) + (counts[c] ?? 0);
    }
    if (people.size) {
      const t = sheet.addRow(["", "Total", "", "", ...days.map(() => ""), ...CATEGORIES.map((c) => totals[c] ?? 0), totals.unmarked, totals.outside, totals.credit]);
      t.font = { bold: true };
      t.eachCell((cell) => { cell.border = { top: { style: "thin" } }; });
    }
    const dept = addSheet(workbook, "Department Summary", { brand, title: "Department summary", context: ctx, freezeColumns: 1,
      columns: [{ key: "d", header: "Department", width: 24 }, { key: "e", header: "Employees", width: 11 }, ...CATEGORIES.map((c) => ({ key: c, header: CATEGORY_LABEL[c], width: 10 })),
        { key: "u", header: "Unmarked", width: 10 }, { key: "cr", header: "Present credit", width: 11 }] });
    for (const [name, v] of [...byDept.entries()].sort()) addRow(dept, [name, v.employees, ...CATEGORIES.map((c) => v[c] ?? 0), v.unmarked, v.credit]);
    return { summary: totals, count: people.size, extraSummary: [["Employees", people.size], ["Unmarked days (expected, not finalized)", totals.unmarked],
      ["Days not expected (outside employment, eligibility or this site)", totals.outside], ["Present credit", totals.credit],
      ["Public holidays in period", holidaySet.size]], legendExtra: [["(blank, shaded)", "Expected that day but no finalized attendance (unmarked)", "FFFFF4D6"],
      ["·", "Not expected that day: before joining, after separation, not enrolled in attendance, or placed at another site", "FFF4F5F6"],
      ["(blank, white)", "Future date"], ["Dark day header", "Public holiday at this site"]] };
  },

  // Totals per date for the site (finalized only), with expected headcount.
  async site({ workbook, brand, ctx, siteId, from, to, departmentId, today }) {
    const sheet = addSheet(workbook, "Site attendance", { brand, title: "Site attendance by date", context: ctx, freezeColumns: 1,
      columns: [{ key: "date", header: "Date", width: 12 }, { key: "expected", header: "Expected", width: 10 }, ...CATEGORIES.map((c) => ({ key: c, header: CATEGORY_LABEL[c], width: 10 })),
        { key: "unmarked", header: "Unmarked", width: 10 }, { key: "state", header: "Sheet", width: 12 }] });
    const rows = await finalizedRecords(siteId, from, to, departmentId);
    const sessions = new Map((await pool.query("SELECT attendance_date, status FROM attendance_sessions WHERE site_id = $1 AND attendance_date BETWEEN $2::date AND $3::date", [siteId, from, to])).rows.map((x) => [x.attendance_date, x.status]));
    const totals = {};
    let count = 0;
    for (const day of daysBetween(from, to)) {
      if (day > today) break;
      const expected = (await roster(siteId, day, departmentId ?? null)).length;
      const finalized = sessions.get(day) === "FINALIZED";
      const counts = {};
      if (finalized) for (const r of rows) if (r.attendance_date === day && r.category) counts[r.category] = (counts[r.category] ?? 0) + 1;
      const marked = Object.values(counts).reduce((a, b) => a + b, 0);
      const row = sheet.addRow([new Date(`${day}T00:00:00Z`), expected, ...CATEGORIES.map((c) => counts[c] ?? 0), finalized ? Math.max(0, expected - marked) : expected,
        finalized ? "Finalized" : sessions.get(day) === "DRAFT" ? "Draft" : "Not started"]);
      row.getCell(1).numFmt = "yyyy-mm-dd";
      for (const c of CATEGORIES) totals[c] = (totals[c] ?? 0) + (counts[c] ?? 0);
      count += 1;
    }
    return { summary: totals, count };
  },

  // Who is (or was) enrolled in daily attendance, and when.
  async eligibility({ workbook, brand, ctx, siteId, from, to, departmentId }) {
    const sheet = addSheet(workbook, "Eligibility", { brand, title: "Attendance eligibility records", context: ctx, freezeColumns: 2,
      columns: [{ key: "id", header: "Employee ID", width: 13 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 18 },
        { key: "from", header: "Enrolled from", width: 13 }, { key: "to", header: "Enrolled until", width: 13 }, { key: "reason", header: "Reason", width: 30 }, { key: "by", header: "Recorded by", width: 20 }] });
    const { rows } = await pool.query(
      `SELECT e.employee_code, e.full_legal_name, d.name AS department_name, el.effective_from, el.effective_to, el.reason, u.full_name AS by_name
         FROM attendance_eligibility el JOIN employees e ON e.id = el.employee_id
         LEFT JOIN LATERAL (SELECT ea.department_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= $3::date
                             ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1) dep ON true
         LEFT JOIN departments d ON d.id = dep.department_id LEFT JOIN users u ON u.id = el.created_by_user_id
        WHERE e.primary_site_id = $1 AND el.effective_from <= $3::date AND (el.effective_to IS NULL OR el.effective_to >= $2::date)
          AND ($4::uuid IS NULL OR dep.department_id = $4)
        ORDER BY e.full_legal_name, el.effective_from LIMIT 20000`, [siteId, from, to, departmentId]);
    for (const r of rows) {
      const row = sheet.addRow([sanitizeCell(r.employee_code), sanitizeCell(r.full_legal_name), sanitizeCell(r.department_name ?? ""), new Date(`${r.effective_from}T00:00:00Z`),
        r.effective_to ? new Date(`${r.effective_to}T00:00:00Z`) : "Open", sanitizeCell(r.reason ?? ""), sanitizeCell(r.by_name ?? "")]);
      row.getCell(4).numFmt = "yyyy-mm-dd"; if (r.effective_to) row.getCell(5).numFmt = "yyyy-mm-dd";
    }
    return { summary: null, count: rows.length };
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
      const row = addRow(sheet, [new Date(`${r.attendance_date}T00:00:00Z`), finalized ? r.label ?? "Unmarked" : "Not finalized", finalized ? CATEGORY_LABEL[r.category] ?? "" : "", finalized ? r.remarks ?? "" : "", finalized ? "Finalized" : "Draft"]);
      row.getCell(1).numFmt = "yyyy-mm-dd";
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

// Renders one attendance report into `workbook` (module endpoint and the
// Reports & Exports Center). Authorization and scope are enforced here.
export async function renderReport(actor, key, query, workbook) {
  if (!REPORT_KEYS.includes(key)) throw new ValidationError("Unknown report.");
  const input = parse(querySchema, query);
  if (input.to < input.from || input.to > addDays(input.from, 366)) throw new ValidationError("Choose a period of at most one year.");
  if (key === "monthly-register" && input.to > addDays(input.from, 30)) throw new ValidationError("The monthly register covers at most 31 days.");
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
  const ctx = ownReport ? `Own attendance · ${input.from} to ${input.to}` : `${site}${dept ? ` · ${dept}` : " · all departments"} · ${input.from} to ${input.to}`;
  workbook.creator = brand.name;
  workbook.created = new Date();
  const statuses = (await pool.query("SELECT short_code, label, category, credit FROM attendance_statuses ORDER BY sort_order, label")).rows;
  const result = await BUILDERS[key]({ workbook, brand, ctx, siteId: ownReport ? null : input.siteId, from: input.from, to: input.to, departmentId, employeeId: input.employeeId, today: companyToday() });
  if (result.summary) {
    const summary = addSheet(workbook, "Summary", {
      brand, title: "Summary", context: ctx, orientation: "portrait",
      columns: [{ key: "category", header: "Category", width: 44 }, { key: "count", header: "Days recorded (finalized)", width: 24 }],
    });
    for (const c of CATEGORIES) addRow(summary, [CATEGORY_LABEL[c], result.summary[c] ?? 0]);
    for (const [k, v] of result.extraSummary ?? []) addRow(summary, [k, v]);
  }
  addLegend(workbook, brand, statuses, result.legendExtra);
  return { count: result.count, metadata: { module: "attendance", report: key, siteId: input.siteId, from: input.from, to: input.to, departmentId, own: Boolean(ownReport), rows: result.count } };
}

export async function buildReport(actor, key, query) {
  const workbook = new ExcelJS.Workbook();
  const { metadata } = await renderReport(actor, key, query, workbook);
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "WORKFORCE_EXPORT_GENERATED", metadata });
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: safeExportFilename(`attendance_${key.replace(/-/g, "_")}`, "xlsx") };
}
