import { pick } from "../../shared/reports/filters.js";
import { addRow, addSheet, branding, fill, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { calendar } from "./calendar.service.js";
import { renderInsightReport } from "./insights-reports.service.js";
import { setupExceptions } from "./setup.service.js";

// Workforce Insights report providers. Every figure comes from the Phase 5
// services (overview classification, calendar, setup), so a report and the
// dashboard can never disagree. Each employee is counted once.
const EXPORT = ["workforce_insights.export"];
const scope = { siteId: {}, departmentId: {} };
const I = (id, title, description, extra) => ({ id: `workforce_insights.${id}`, module: "workforce_insights", category: "INSIGHTS", title, description,
  confidentiality: "CONFIDENTIAL", permissions: EXPORT, scopes: ["site", "department"], ...extra });
const overviewRun = (key) => (actor, f, { workbook }) => renderInsightReport(actor, key, pick(f, ["siteId", "departmentId", "employmentTypeId", "date"]), workbook);
const calendarPeriod = { default: "NEXT_30_DAYS", presets: ["CURRENT_MONTH", "NEXT_30_DAYS", "CUSTOM"], maxDays: 62 };
const cal = (actor, f) => calendar(actor, pick(f, ["siteId", "departmentId", "from", "to"]), { all: true });

async function absences(actor, f, { workbook }, returnsOnly) {
  const c = await cal(actor, f);
  const rows = c.employees.flatMap((e) => e.absences.filter((a) => a.status === "APPROVED" && (!returnsOnly || (a.returnOn >= c.from && a.returnOn <= c.to)))
    .map((a) => ({ code: e.employeeCode, name: e.name, dept: e.department, kind: a.kind === "ROTATION" ? "Rotation" : a.category, start: a.startDate, end: a.endDate, back: a.returnOn })))
    .sort((a, b) => (returnsOnly ? a.back.localeCompare(b.back) : a.start.localeCompare(b.start)));
  tableReport(workbook, { brand: await branding(), title: returnsOnly ? "Expected employee return dates" : "Upcoming employee absences", context: `${c.from} to ${c.to} · approved absence only`,
    columns: [{ key: "code", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 20 },
      { key: "kind", header: "Absence", width: 18 }, { key: "start", header: "From", type: "date" }, { key: "end", header: "Last day away", type: "date" }, { key: "back", header: "Expected back", type: "date" }], rows });
  return { count: rows.length };
}

async function staffingWarnings(actor, f, { workbook }) {
  const c = await cal(actor, f);
  const rows = c.staffing.flatMap((d) => d.days.filter((x) => x.short).map((x) => ({ date: x.date, dept: d.department, headcount: d.headcount, away: x.away, available: x.available, minimum: d.minimum })));
  tableReport(workbook, { brand: await branding(), title: "Staffing threshold warnings", context: `${c.from} to ${c.to} · advisory minimums; approvals are never blocked`,
    columns: [{ key: "date", header: "Date", type: "date" }, { key: "dept", header: "Department", width: 24 }, { key: "headcount", header: "Employees", type: "number" },
      { key: "away", header: "Away (approved)", type: "number" }, { key: "available", header: "Expected available", type: "number", fill: () => FILLS.BAD }, { key: "minimum", header: "Advisory minimum", type: "number" }],
    rows, freezeColumns: 1, legend: [["Expected available", "Below the department's advisory minimum on that day", FILLS.BAD]] });
  return { count: rows.length };
}

// People as rows and days as columns: L = approved leave, R = approved
// rotation, ? = pending request (only for people allowed to see requests).
async function calendarExport(actor, f, { workbook }) {
  const c = await cal(actor, f);
  const brand = await branding();
  const columns = [{ key: "code", header: "Employee ID", width: 13 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 16 },
    ...c.days.map((d) => ({ key: d, header: `${Number(d.slice(8))}\n${["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"][new Date(`${d}T00:00:00Z`).getUTCDay()]}`, width: 4.6 }))];
  const sheet = addSheet(workbook, "Workforce Calendar", { brand, title: "Workforce calendar", context: `${c.from} to ${c.to}`, columns, freezeColumns: 3 });
  const holidays = new Set(c.holidays.map((h) => h.date));
  c.days.forEach((d, i) => { if (holidays.has(d)) fill(sheet.getRow(5).getCell(4 + i), "FF1F6F6F"); });
  for (const e of c.employees) {
    const code = (d) => {
      const a = e.absences.find((x) => x.startDate <= d && x.endDate >= d && x.status === "APPROVED") ?? e.absences.find((x) => x.startDate <= d && x.endDate >= d);
      if (!a) return "";
      return a.status === "PENDING" ? "?" : a.kind === "ROTATION" ? "R" : "L";
    };
    const row = addRow(sheet, [e.employeeCode, e.name, e.department ?? "", ...c.days.map(code)]);
    c.days.forEach((d, i) => {
      const v = row.getCell(4 + i).value;
      row.getCell(4 + i).alignment = { horizontal: "center" };
      if (v) fill(row.getCell(4 + i), v === "L" ? FILLS.INFO : v === "R" ? FILLS.ROTATION : FILLS.WARN);
    });
  }
  const legend = addSheet(workbook, "Legend", { brand, title: "Legend", context: "Codes repeat the colours.", orientation: "portrait", columns: [{ key: "k", header: "Code", width: 10 }, { key: "v", header: "Meaning", width: 60 }] });
  for (const [k, v, argb] of [["L", "Approved leave", FILLS.INFO], ["R", "Approved rotation", FILLS.ROTATION], ["?", "Request awaiting a decision (shown only to people who may see requests)", FILLS.WARN], ["Dark day header", "Public holiday"]]) {
    const r = addRow(legend, [k, v]);
    if (argb) fill(r.getCell(1), argb);
  }
  return { count: c.employees.length };
}

async function setup(actor, f, { workbook }) {
  const s = await setupExceptions(actor, pick(f, ["siteId", "departmentId"]));
  const rows = s.employees.map((e) => ({ code: e.employeeCode, name: e.name, site: e.site, dept: e.department, issues: e.issues.map((i) => s.issueTypes[i].label).join("; ") }));
  tableReport(workbook, { brand: await branding(), title: "Workforce setup and configuration exceptions", context: `As of ${s.date} · ${s.complete} of ${s.total} employees fully set up`,
    columns: [{ key: "code", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "site", header: "Site", width: 18 }, { key: "dept", header: "Department", width: 20 }, { key: "issues", header: "Missing", width: 60 }],
    rows, summary: [["Employees in scope", s.total], ["Fully set up", s.complete], ...Object.entries(s.counts).map(([k, n]) => [s.issueTypes[k].label, n])] });
  return { count: rows.length };
}

export const providers = [
  I("summary", "Workforce availability summary", "Each employee's status for one date (confirmed, planned, unmarked or not enrolled), counted once.", { filters: { ...scope, employmentTypeId: {}, date: {} }, render: overviewRun("summary") }),
  I("distribution", "Workforce status distribution", "How many employees are in each status on one date, with definitions; each employee counted once.", { filters: { ...scope, employmentTypeId: {}, date: {} }, render: overviewRun("distribution") }),
  I("departments", "Department staffing availability", "Employees, expected available, away and unmarked per department on one date, against advisory minimums.", { filters: { ...scope, date: {} }, render: overviewRun("departments") }),
  I("upcoming-absences", "Upcoming employee absences", "Approved leave and rotation in the period.", { requires: ["workforce_insights.calendar"], filters: { ...scope, period: calendarPeriod }, render: (a, f, c) => absences(a, f, c, false) }),
  I("expected-returns", "Expected employee return dates", "Employees due back during the period after approved absence.", { requires: ["workforce_insights.calendar"], filters: { ...scope, period: calendarPeriod }, render: (a, f, c) => absences(a, f, c, true) }),
  I("staffing-warnings", "Staffing threshold warnings", "Days when a department's expected availability falls below its advisory minimum.", { requires: ["workforce_insights.calendar"], filters: { ...scope, period: calendarPeriod }, render: staffingWarnings }),
  I("calendar", "Workforce calendar", "People by day with approved leave and rotation codes.", { requires: ["workforce_insights.calendar"], filters: { ...scope, period: calendarPeriod }, render: calendarExport }),
  I("setup", "Workforce setup exceptions", "Employees missing attendance enrollment, a rotation policy, leave allocation or other setup.", { requires: ["workforce_insights.setup"], filters: scope, render: setup }),
];
