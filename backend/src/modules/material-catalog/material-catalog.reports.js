import pool from "../../config/database.js";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { assertRowLimit } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { resolveListDepartmentScope } from "./material-catalog.authorization.js";

// Material catalogue report providers. Department scope comes from the
// catalogue's own rule (resolveListDepartmentScope); archived entries need
// material_catalog.manage, as in the catalogue screens. This is a catalogue,
// not stock: quantities on hand are a future Inventory module.
const STATUS = { values: ["ACTIVE", "ARCHIVED"], labels: { ACTIVE: "Active", ARCHIVED: "Archived" } };

async function departmentCatalog(actor, f, { workbook }) {
  const { departmentId, unfiltered } = resolveListDepartmentScope(actor, f.departmentId);
  if (!unfiltered && !departmentId) throw new ForbiddenError("You aren't assigned to a department.");
  if (f.status === "ARCHIVED" && !actor.permissions.has("material_catalog.manage")) throw new ForbiddenError("Archived entries need catalogue management access.");
  const { rows } = await pool.query(
    `SELECT d.name AS department, ci.name AS item, ci.description, uom.code AS unit, uom.name AS unit_name, (dmc.is_active AND ci.is_active) AS active
       FROM department_material_catalog dmc JOIN company_items ci ON ci.id = dmc.company_item_id
       JOIN units_of_measure uom ON uom.id = dmc.default_uom_id JOIN departments d ON d.id = dmc.department_id
      WHERE ($1::uuid IS NULL OR dmc.department_id = $1)
        AND (($2::text IS NULL AND dmc.is_active AND ci.is_active) OR ($2 = 'ACTIVE' AND dmc.is_active AND ci.is_active) OR ($2 = 'ARCHIVED' AND NOT (dmc.is_active AND ci.is_active)))
      ORDER BY d.name, ci.name LIMIT 50001`, [departmentId ?? null, f.status ?? null]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Department material catalogue", context: f.status === "ARCHIVED" ? "Archived entries" : "Active entries",
    columns: [{ key: "department", header: "Department", width: 22 }, { key: "item", header: "Item", width: 30 }, { key: "description", header: "Description", width: 40 },
      { key: "unit", header: "Unit", width: 8 }, { key: "unit_name", header: "Unit name", width: 14 }, { key: "state", header: "Status", width: 10, fill: (r) => (r.active ? null : FILLS.MUTED) }],
    rows: rows.map((r) => ({ ...r, state: r.active ? "Active" : "Archived" })) });
  return { count: rows.length };
}

async function companyCatalog(actor, f, { workbook }) {
  if (actor.role !== "CEO" && !actor.permissions.has("material_catalog.all_departments")) throw new ForbiddenError();
  const { rows } = await pool.query(
    `SELECT ci.name AS item, ci.description, ci.is_active AS active, (SELECT count(*)::int FROM department_material_catalog dmc WHERE dmc.company_item_id = ci.id AND dmc.is_active) AS departments
       FROM company_items ci WHERE ($1::text IS NULL OR ($1 = 'ACTIVE') = ci.is_active) ORDER BY ci.name LIMIT 50001`, [f.status ?? null]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Company material catalogue", context: f.status ? STATUS.labels[f.status] : "All items",
    columns: [{ key: "item", header: "Item", width: 32 }, { key: "description", header: "Description", width: 44 }, { key: "departments", header: "Departments using it", type: "number" },
      { key: "state", header: "Status", width: 10, fill: (r) => (r.active ? null : FILLS.MUTED) }],
    rows: rows.map((r) => ({ ...r, state: r.active ? "Active" : "Archived" })) });
  return { count: rows.length };
}

export const providers = [
  { id: "material_catalog.department", module: "material_catalog", category: "MATERIALS", title: "Department material catalogue", description: "Items each department can request, with units; active or archived.",
    confidentiality: "INTERNAL", permissions: ["material_catalog.export"], requires: ["material_catalog.view"], scopes: ["department"], filters: { departmentId: {}, status: STATUS }, render: departmentCatalog },
  { id: "material_catalog.company", module: "material_catalog", category: "MATERIALS", title: "Company material catalogue", description: "Every company item and how many departments use it.",
    confidentiality: "INTERNAL", permissions: ["material_catalog.export"], requires: ["material_catalog.all_departments"], scopes: ["company"], filters: { status: STATUS }, render: companyCatalog },
];
