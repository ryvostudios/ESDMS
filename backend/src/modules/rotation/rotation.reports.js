import { ForbiddenError } from "../../shared/errors/app-error.js";
import { pick } from "../../shared/reports/filters.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { balances } from "./rotation-entitlements.service.js";
import { renderRotationReport } from "./rotation-reports.service.js";

// Rotation report providers. Every figure comes from the entitlement ledger
// and the module's own services; nothing is recalculated here.
const MGMT = ["rotation.export"];
const scope = { siteId: {}, departmentId: {} };
const keys = ["siteId", "departmentId", "employeeId", "from", "to"];
const run = (key) => (actor, f, { workbook }) => renderRotationReport(actor, key, pick(f, keys), workbook);
const R = (id, title, description, filters, extra = {}) => ({ id: `rotation.${id}`, module: "rotation", category: "ROTATION", title, description, confidentiality: "CONFIDENTIAL",
  permissions: MGMT, scopes: ["site", "department"], filters, render: run(extra.key ?? id), ...extra });
const MY = (id, key, title, description, filters = {}) => ({ id: `rotation.${id}`, module: "rotation", category: "MY", title, description, confidentiality: "INTERNAL",
  permissions: ["rotation.self.view"], self: true, scopes: ["self"], filters, render: run(key) });

// Legacy balances and accrual flags waiting for HR, exactly as the Rotation
// workspace lists them (balances() with setup RECONCILIATION).
async function reconciliation(actor, f, { workbook }) {
  if (!actor.permissions.has("rotation.export")) throw new ForbiddenError();
  const rows = await balances(actor, { setup: "RECONCILIATION", ...pick(f, ["siteId"]) });
  tableReport(workbook, { brand: await branding(), title: "Legacy balance reconciliation", context: "Employees whose rotation balance needs HR reconciliation",
    columns: [{ key: "name", header: "Name", width: 28 }, { key: "siteName", header: "Site", width: 18 }, { key: "legacyDays", header: "Legacy days", type: "days" },
      { key: "reconciliationFlags", header: "Corrections to reconcile", type: "number" }, { key: "setup", header: "Setup state", width: 18 }],
    rows, freezeColumns: 1 });
  return { count: rows.length };
}

export const providers = [
  R("balances", "Employee rotation balances", "Accumulated, available and expired rotation days per employee today, with the next expiry.", { ...scope, employeeId: {} }),
  R("accrual", "Rotation accrual history", "Days earned in the period from finalized attendance, with policy and version.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  R("consumption", "Rotation consumption history", "Rotation days taken in the period.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  R("reserved", "Reserved rotation days", "Days reserved by approved rotations for future dates.", { ...scope, employeeId: {} }),
  R("expiring", "Expiring rotation entitlements", "Unused rotation days that will expire in the period.", { ...scope, employeeId: {}, period: { default: "NEXT_90_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 731 } }),
  R("expired", "Expired rotation entitlements", "Rotation days that expired in the period.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  R("assignments", "Rotation policy assignments", "Which policy each employee follows, from when, and whether the opening balance is confirmed.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 3660 } }),
  R("opening", "Rotation opening balances and adjustments", "Opening balances and manual adjustments recorded in the period.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  R("exceptions", "Attendance-based accrual exceptions", "Earned days reversed or flagged for HR after an attendance correction.", { ...scope, employeeId: {}, period: { default: "CURRENT_YEAR", maxDays: 731 } }),
  { id: "rotation.reconciliation", module: "rotation", category: "ROTATION", title: "Legacy balance reconciliation", confidentiality: "CONFIDENTIAL", permissions: MGMT, requires: ["rotation.view"],
    scopes: ["site"], description: "Employees whose legacy rotation balance or corrected accruals still need HR reconciliation.", filters: { siteId: {} }, render: reconciliation },
  R("employee", "Employee rotation entitlement history", "One employee's earned, used and expired rotation days.", { siteId: {}, employeeId: { required: true } }),
  MY("my-history", "employee", "My rotation entitlement history", "Every rotation day you earned, used or lost."),
  MY("my-balance", "my-balances", "My rotation balance", "Your accumulated, available and expired rotation days."),
  MY("my-adjustments", "my-adjustments", "My rotation opening balance and adjustments", "Opening balance and adjustments recorded for you.", { period: { default: "CURRENT_YEAR", maxDays: 3660 } }),
];
