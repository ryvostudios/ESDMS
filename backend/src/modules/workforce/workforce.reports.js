import pool from "../../config/database.js";
import { pick } from "../../shared/reports/filters.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { renderWorkforceReport } from "../reports/reports.service.js";

// Workforce report providers. Management reports run through the Workforce
// report service (site scope, hidden document types, compensation only with
// compensation.export). Self-service reports read only the signed-in
// employee's own records.
const BASE = { module: "workforce", category: "WORKFORCE", permissions: ["workforce.export"], scopes: ["site"] };
const NEEDS = ["employees.view", "workforce.reports.view"];
const days = (from, to) => Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));
const run = (key) => (actor, f, { workbook }) => {
  const q = pick(f, ["siteId", "from", "to"]);
  if (key === "expiring-documents") return renderWorkforceReport(actor, key, { siteId: f.siteId, withinDays: days(currentDateInAppTimezone(), f.to) }, workbook);
  return renderWorkforceReport(actor, key, q, workbook);
};
const W = (key, title, description, { filters = { siteId: {} }, extra = [], confidentiality = "CONFIDENTIAL" } = {}) => ({
  ...BASE, id: `workforce.${key}`, title, description, confidentiality, requires: [...NEEDS, ...extra], filters, render: run(key) });
const history = { siteId: {}, period: { default: "CURRENT_YEAR", allowAll: true, maxDays: 36600 } };

async function myEmployment(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT a.effective_date, s.name AS site, d.name AS department, p.name AS position, et.name AS employment_type
       FROM employment_assignments a JOIN sites s ON s.id = a.site_id LEFT JOIN departments d ON d.id = a.department_id
       LEFT JOIN positions p ON p.id = a.position_id LEFT JOIN employment_types et ON et.id = a.employment_type_id
      WHERE a.employee_id = $1 ORDER BY a.effective_date, a.created_at`, [actor.employeeId]);
  tableReport(workbook, { brand: await branding(), title: "My employment record", context: "Your placements over time", freezeColumns: 1,
    columns: [{ key: "effective_date", header: "From", type: "date" }, { key: "site", header: "Site", width: 20 }, { key: "department", header: "Department", width: 20 },
      { key: "position", header: "Position", width: 20 }, { key: "employment_type", header: "Employment type", width: 18 }], rows });
  return { count: rows.length };
}

// Only document types employees may see, latest version each, metadata only.
async function myDocuments(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT dt.name AS type, d.version, d.uploaded_at::date AS uploaded, d.expiry_date, d.verification_status
       FROM (SELECT DISTINCT ON (document_type_id) * FROM employee_documents WHERE employee_id = $1 AND withdrawn_at IS NULL ORDER BY document_type_id, version DESC) d
       JOIN employee_document_types dt ON dt.id = d.document_type_id AND dt.employee_can_view
      ORDER BY dt.sort_order, dt.name`, [actor.employeeId]);
  tableReport(workbook, { brand: await branding(), title: "My documents", context: "Documents on your record (details only, no files)", freezeColumns: 1,
    columns: [{ key: "type", header: "Document", width: 26 }, { key: "version", header: "Version", type: "number" }, { key: "uploaded", header: "Uploaded", type: "date" },
      { key: "expiry_date", header: "Expires", type: "date" }, { key: "verification_status", header: "Verification", width: 16 }], rows });
  return { count: rows.length };
}

export const providers = [
  W("employee-master", "Employee master register", "Every employee with status, site, department, position, employment type and joining date (current pay only with pay-export authority).", { filters: {} }),
  W("active-employees", "Active employee register", "Active employees with their current placement."),
  W("former-employees", "Inactive and separated employees", "Inactive, resigned and terminated employees."),
  W("by-site", "Employees by site", "Employees grouped by site."),
  W("by-department", "Employees by department", "Employees grouped by department."),
  W("by-position", "Employees by position", "Employees grouped by position."),
  W("by-employment-type", "Employment type breakdown", "Employees grouped by employment type."),
  W("joining-separation", "Joining and separation history", "Who joined or left in the period, with dates.", { filters: history }),
  W("joining-date", "Joining dates", "Employees who joined in the period.", { filters: history }),
  W("assignment-history", "Employment assignment history", "Every placement change with site, department, position, manager and reason.", { filters: history }),
  W("directory", "Employee directory", "Active employees with work placement only (no personal contact or identity details).", { confidentiality: "INTERNAL" }),
  W("profile-completion", "Profile completion", "Whether each employee's core profile details are recorded (not the values)."),
  W("missing-required-data", "Missing required profile data", "Employees missing a required profile detail (not the values)."),
  W("document-register", "Employee document register", "Latest version of each document type per employee: version, upload date, expiry and verification (no files).", { extra: ["employee_documents.view"] }),
  W("missing-required-documents", "Missing required documents", "Required document types not yet on file.", { extra: ["employee_documents.view"] }),
  W("expiring-documents", "Expiring and expired documents", "Documents expired or expiring within the period.", { extra: ["employee_documents.view"],
    filters: { siteId: {}, period: { default: "NEXT_30_DAYS", presets: ["NEXT_30_DAYS", "NEXT_90_DAYS", "CUSTOM"], maxDays: 366 } } }),
  W("contract-metadata", "Employment contract records", "Contract numbers, types, dates and status (no contract files).", { extra: ["contract.view"] }),
  { ...W("compensation", "Compensation records", "Compensation history with amounts and effective dates.", { extra: ["compensation.export"], confidentiality: "RESTRICTED" }) },
  W("custom-fields", "Reportable custom fields", "Custom profile fields HR marked reportable (never sensitive fields)."),
  { id: "workforce.my-employment", module: "workforce", category: "MY", title: "My employment record", description: "Your site, department, position and employment type over time.",
    confidentiality: "INTERNAL", permissions: ["profile.self.view"], self: true, scopes: ["self"], filters: {}, render: myEmployment },
  { id: "workforce.my-documents", module: "workforce", category: "MY", title: "My documents", description: "The documents on your record that you can see: type, version, expiry and verification.",
    confidentiality: "INTERNAL", permissions: ["profile.self.view"], self: true, scopes: ["self"], filters: {}, render: myDocuments },
];
