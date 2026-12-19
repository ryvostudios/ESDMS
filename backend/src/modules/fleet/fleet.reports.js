import pool from "../../config/database.js";
import { assertRowLimit } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";

// Fleet report providers: the master registers the Fleet module keeps. Site
// scope mirrors fleet.service listScope (own site unless company-wide).
// Fleet does not record maintenance, fuel or utilization, so there are no
// such reports; vehicle movements are in the Gate Pass reports. Driver CNIC
// and phone numbers are not exported.
const siteOf = (actor, requested) => {
  const scope = employeeSiteFilter(actor);
  return scope === null ? requested ?? null : scope;
};
const ACTIVE = { values: ["ACTIVE", "INACTIVE"], labels: { ACTIVE: "Active", INACTIVE: "Inactive" } };
const active = (s) => (s === "ACTIVE" ? true : s === "INACTIVE" ? false : null);

async function drivers(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT d.name, d.driver_type, d.company, s.name AS site, d.licence_number, d.licence_expiry, d.is_active, e.employee_code
       FROM drivers d JOIN sites s ON s.id = d.site_id LEFT JOIN employees e ON e.id = d.employee_id
      WHERE ($1::uuid IS NULL OR d.site_id = $1) AND ($2::boolean IS NULL OR d.is_active = $2) ORDER BY s.name, d.name LIMIT 50001`, [siteOf(actor, f.siteId), active(f.status)]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Driver master register", context: f.status ? `${f.status === "ACTIVE" ? "Active" : "Inactive"} drivers` : "All drivers",
    columns: [{ key: "name", header: "Driver", width: 26 }, { key: "driver_type", header: "Type", width: 14 }, { key: "company", header: "Company", width: 20 }, { key: "site", header: "Site", width: 18 },
      { key: "employee_code", header: "Employee ID", width: 14 }, { key: "licence_number", header: "Licence number", width: 18 }, { key: "licence_expiry", header: "Licence expiry", type: "date" },
      { key: "state", header: "Status", width: 10, fill: (r) => (r.is_active ? null : FILLS.MUTED) }],
    rows: rows.map((r) => ({ ...r, state: r.is_active ? "Active" : "Inactive" })), summary: [["Active", rows.filter((r) => r.is_active).length], ["Inactive", rows.filter((r) => !r.is_active).length]] });
  return { count: rows.length };
}

async function vehicles(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT v.registration_number, v.vehicle_type, v.make, v.model, v.color, v.owner_company, s.name AS site, v.is_active
       FROM vehicles v JOIN sites s ON s.id = v.site_id
      WHERE ($1::uuid IS NULL OR v.site_id = $1) AND ($2::boolean IS NULL OR v.is_active = $2) ORDER BY s.name, v.registration_number LIMIT 50001`, [siteOf(actor, f.siteId), active(f.status)]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Vehicle master register", context: f.status ? `${f.status === "ACTIVE" ? "Active" : "Inactive"} vehicles` : "All vehicles",
    columns: [{ key: "registration_number", header: "Registration", width: 16 }, { key: "vehicle_type", header: "Type", width: 14 }, { key: "make", header: "Make", width: 14 },
      { key: "model", header: "Model", width: 14 }, { key: "color", header: "Colour", width: 10 }, { key: "owner_company", header: "Owner", width: 20 }, { key: "site", header: "Site", width: 18 },
      { key: "state", header: "Status", width: 10, fill: (r) => (r.is_active ? null : FILLS.MUTED) }],
    rows: rows.map((r) => ({ ...r, state: r.is_active ? "Active" : "Inactive" })), summary: [["Active", rows.filter((r) => r.is_active).length], ["Inactive", rows.filter((r) => !r.is_active).length]] });
  return { count: rows.length };
}

export const providers = [
  { id: "fleet.drivers", module: "fleet", category: "FLEET", title: "Driver master register", description: "Drivers with type, company, site, licence number and expiry, and whether they're active (no CNIC or phone).",
    confidentiality: "INTERNAL", permissions: ["driver.export"], requires: ["driver.view"], scopes: ["site"], filters: { siteId: {}, status: ACTIVE }, render: drivers },
  { id: "fleet.vehicles", module: "fleet", category: "FLEET", title: "Vehicle master register", description: "Vehicles with type, make, model, owner, site and whether they're active.",
    confidentiality: "INTERNAL", permissions: ["vehicle.export"], requires: ["vehicle.view"], scopes: ["site"], filters: { siteId: {}, status: ACTIVE }, render: vehicles },
];
