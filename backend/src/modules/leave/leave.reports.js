import { pick } from "../../shared/reports/filters.js";
import { renderLeaveReport } from "./leave-reports.service.js";

// Leave report providers. Balances come from the entitlement ledger through
// leave-reports.service.js (no separate calculation); reasons, messages,
// internal notes and attachments are never exported.
const MGMT = ["leave.export"];
const STATUSES = ["SUBMITTED", "INFO_REQUESTED", "APPROVED", "REJECTED", "CANCELLATION_REQUESTED", "CANCELLED"];
const STATUS_LABELS = { SUBMITTED: "Awaiting review", INFO_REQUESTED: "Waiting for employee", APPROVED: "Approved", REJECTED: "Rejected", CANCELLATION_REQUESTED: "Cancellation requested", CANCELLED: "Cancelled / withdrawn" };
const scope = { siteId: {}, departmentId: {}, leaveTypeId: {} };
const keys = ["siteId", "departmentId", "employeeId", "leaveTypeId", "kind", "status", "from", "to"];
const run = (key) => (actor, f, { workbook }) => renderLeaveReport(actor, key, pick(f, keys), workbook);
const L = (id, title, description, filters, extra = {}) => ({ id: `leave.${id}`, module: "leave", category: "LEAVE", title, description, confidentiality: "CONFIDENTIAL",
  permissions: MGMT, scopes: ["site", "department"], filters, render: run(extra.key ?? id), ...extra });
const MY = (id, key, title, description, filters = {}) => ({ id: `leave.${id}`, module: "leave", category: "MY", title, description, confidentiality: "INTERNAL",
  permissions: ["leave.self.view"], self: true, scopes: ["self"], filters, render: run(key) });

export const providers = [
  L("requests", "Leave request register", "Every leave and rotation request overlapping the period with category, days, status and who holds it.",
    { ...scope, employeeId: {}, kind: { values: ["LEAVE", "ROTATION"], labels: { LEAVE: "Leave", ROTATION: "Rotation" } }, status: { values: STATUSES, labels: STATUS_LABELS }, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  L("decisions", "Leave approval history", "Decisions made in the period: approved or rejected, by whom, at which level, transfers and the reason given to the employee.",
    { ...scope, employeeId: {}, period: { default: "CURRENT_MONTH", maxDays: 731 } }),
  L("status-summary", "Leave status summary", "How many requests and days overlap the period, by category and status.", { ...scope, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  L("balances", "Leave balances by category", "Granted, available and expired days per employee and category today, with the next expiry.", { ...scope, employeeId: {} }),
  L("allocation", "Leave allocation history", "Entitlements allocated in the period, with the rules version and expiry.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  L("consumption", "Leave consumption history", "Each day taken from an entitlement, and released days.", { ...scope, employeeId: {}, period: { default: "CURRENT_MONTH", maxDays: 731 } }),
  L("reserved", "Reserved leave entitlements", "Days already reserved by approved requests for future dates.", { ...scope, employeeId: {} }),
  L("expiring", "Expiring leave balances", "Unused days that will expire in the period.", { ...scope, employeeId: {}, period: { default: "NEXT_90_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 731 } }),
  L("expired", "Expired leave balances", "Days that expired unused in the period.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  L("upcoming", "Upcoming approved leave", "Approved absences from today to the end of the period, with expected return dates.",
    { ...scope, kind: { values: ["LEAVE", "ROTATION"], labels: { LEAVE: "Leave", ROTATION: "Rotation" } }, period: { default: "NEXT_90_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 366 } }),
  L("upcoming-rotations", "Upcoming scheduled rotations", "Approved rotations from today to the end of the period, with expected return dates.",
    { siteId: {}, departmentId: {}, period: { default: "NEXT_90_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 366 } },
    { key: "upcoming", category: "ROTATION", render: (actor, f, { workbook }) => renderLeaveReport(actor, "upcoming", { ...pick(f, keys), kind: "ROTATION" }, workbook) }),
  L("opening", "Leave opening balances and adjustments", "Opening balances and manual adjustments recorded in the period, with reason and who recorded them.",
    { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  L("employee", "Employee leave history", "All of one employee's leave and rotation requests.", { siteId: {}, employeeId: { required: true } }),
  MY("my-requests", "employee", "My leave requests", "All your leave and rotation requests and their status."),
  MY("my-balances", "my-balances", "My leave balances", "Your available, granted and expired leave days by category."),
  MY("my-upcoming", "my-upcoming", "My upcoming approved absence", "Your approved leave and rotation from today.", { period: { default: "NEXT_90_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 366 } }),
  MY("my-adjustments", "my-adjustments", "My leave opening balances and adjustments", "Opening balances and adjustments recorded for you.", { period: { default: "CURRENT_YEAR", maxDays: 731 } }),
];
