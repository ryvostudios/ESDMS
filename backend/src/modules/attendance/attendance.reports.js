import { pick } from "../../shared/reports/filters.js";
import { renderReport } from "./attendance-reports.service.js";

// Attendance report providers (docs/v2/REPORTS.md §3). Rendering, scope and
// authorization live in attendance-reports.service.js; only FINALIZED
// attendance is counted.
const MGMT = ["attendance.export"];
const site = { siteId: { required: true }, departmentId: {} };
const run = (key, extra = []) => (actor, f, { workbook }) => renderReport(actor, key, pick(f, ["siteId", "departmentId", "from", "to", ...extra]), workbook);
const own = (actor, f, { workbook }) => renderReport(actor, "employee", { siteId: actor.siteId, from: f.from, to: f.to, employeeId: actor.employeeId }, workbook);

export const providers = [
  { id: "attendance.daily", module: "attendance", category: "ATTENDANCE", title: "Daily attendance", confidentiality: "CONFIDENTIAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Every employee's status, remarks and who marked it for one day, with draft or finalized state.",
    filters: { ...site, period: { default: "TODAY", presets: ["TODAY", "YESTERDAY", "CUSTOM"], maxDays: 1 } }, render: run("daily") },
  { id: "attendance.monthly-register", module: "attendance", category: "ATTENDANCE", title: "Monthly attendance register", confidentiality: "CONFIDENTIAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Employees as rows and each day as a column, with status codes, totals per status, unmarked days, days outside employment, department summary and legend.",
    filters: { ...site, period: { default: "CURRENT_MONTH", presets: ["CURRENT_MONTH", "PREVIOUS_MONTH", "CUSTOM"], maxDays: 31 } }, render: run("monthly-register") },
  { id: "attendance.annual-summary", module: "attendance", category: "ATTENDANCE", title: "Annual attendance summary", confidentiality: "CONFIDENTIAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Present credit per month and days per status for each employee over a year.",
    filters: { ...site, period: { default: "CURRENT_YEAR", presets: ["CURRENT_YEAR", "PREVIOUS_YEAR", "CUSTOM"], maxDays: 366 } }, render: run("annual-summary") },
  { id: "attendance.employee", module: "attendance", category: "ATTENDANCE", title: "Individual employee attendance", confidentiality: "CONFIDENTIAL", permissions: MGMT, scopes: ["site", "department"],
    description: "One employee's day-by-day attendance with remarks.",
    filters: { siteId: { required: true }, employeeId: { required: true }, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("employee", ["employeeId"]) },
  { id: "attendance.department", module: "attendance", category: "ATTENDANCE", title: "Department attendance", confidentiality: "INTERNAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Finalized days per status for each department.", filters: { ...site, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("department") },
  { id: "attendance.site", module: "attendance", category: "ATTENDANCE", title: "Site attendance by date", confidentiality: "INTERNAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Expected headcount, totals per status and unmarked people for each day, with the sheet's state.", filters: { ...site, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("site") },
  { id: "attendance.corrections", module: "attendance", category: "ATTENDANCE", title: "Attendance correction history", confidentiality: "CONFIDENTIAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Amendments to finalized attendance and employee correction requests with their outcome.", filters: { ...site, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("corrections") },
  { id: "attendance.missing", module: "attendance", category: "ATTENDANCE", title: "Missing attendance submissions", confidentiality: "INTERNAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Days whose attendance sheet wasn't finalized while employees were expected.", filters: { ...site, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("missing") },
  { id: "attendance.eligibility", module: "attendance", category: "ATTENDANCE", title: "Attendance eligibility records", confidentiality: "INTERNAL", permissions: MGMT, scopes: ["site", "department"],
    description: "Who was enrolled in daily attendance during the period, from and until when, and why.", filters: { ...site, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: run("eligibility") },
  { id: "attendance.my-history", module: "attendance", category: "MY", title: "My attendance history", confidentiality: "INTERNAL", permissions: ["attendance.self.view"], self: true, scopes: ["self"],
    description: "Your own day-by-day attendance with totals.", filters: { period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: own },
  { id: "attendance.my-month", module: "attendance", category: "MY", title: "My monthly attendance summary", confidentiality: "INTERNAL", permissions: ["attendance.self.view"], self: true, scopes: ["self"],
    description: "Your attendance for one month with totals per status.", filters: { period: { default: "CURRENT_MONTH", presets: ["CURRENT_MONTH", "PREVIOUS_MONTH", "CUSTOM"], maxDays: 31 } }, render: own },
];
