// V2.1 Phase F: master-data imports (departments, positions, employment types,
// drivers, vehicles, catalog items). Template → preview (every row validated,
// nothing saved) → import (all rows or none, in one transaction; unique
// indexes are the final arbiter). Creates only; existing records are never
// overwritten. Site-scoped administrators can import only their own site.
import ExcelJS from "exceljs";
import { Router } from "express";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { addRow, addSheet, branding } from "../../shared/reports/workbook.js";
import { assertBoundedZip, isoDate, plainCell, uploadedWorkbook, xlsxUpload } from "../../shared/reports/xlsx-import.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";

const MAX_ROWS = 1000;
const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
const key = (...parts) => parts.map((p) => norm(p).toLowerCase()).join("|");

const KINDS = {
  departments: { label: "Departments", permission: "departments.manage", headers: ["Site Code", "Department Name"],
    help: ["Site code exactly as in Administration › Sites.", "Department name (unique per site)."] },
  positions: { label: "Positions", permission: "positions.manage", headers: ["Site Code", "Position Code", "Position Name", "Department Name"],
    help: ["Site code.", "Short code, unique per site.", "Position name, unique per site.", "Optional department at the same site."] },
  employment_types: { label: "Employment types", permission: "employment_types.manage", headers: ["Code", "Name"],
    help: ["Short code, unique.", "Name, unique."] },
  drivers: { label: "Drivers", permission: "driver.manage", headers: ["Site Code", "Name", "Phone", "CNIC", "Licence Number", "Licence Expiry", "Company", "Driver Type"],
    help: ["Site code.", "Full name.", "Phone number.", "Optional CNIC (unique per site).", "Optional licence number (unique per site).", "Optional date YYYY-MM-DD.", "Optional company / contractor.", "Optional driver type code from Option Lists (blank = COMPANY)."] },
  vehicles: { label: "Vehicles", permission: "vehicle.manage", headers: ["Site Code", "Registration Number", "Vehicle Type", "Make", "Model", "Color", "Owner Company"],
    help: ["Site code.", "Registration number (unique per site).", "Optional vehicle type code from Option Lists (blank = OTHER).", "Optional.", "Optional.", "Optional.", "Optional."] },
  catalog: { label: "Material catalog", permission: "material_catalog.manage", headers: ["Site Code", "Department Name", "Item Name", "Default Unit Code"],
    help: ["Site code.", "Department that orders this item.", "Company item name (an existing item with the same name is reused).", "Unit of measure code, e.g. KG."] },
};

function kindOf(name, actor) {
  const kind = Object.hasOwn(KINDS, name) ? KINDS[name] : null;
  if (!kind) throw new NotFoundError("Unknown import type.");
  if (!actor.permissions.has(kind.permission)) throw new ForbiddenError();
  if (name === "catalog" && !["material_catalog.company", "material_catalog.all_departments"].some((p) => actor.permissions.has(p))) {
    throw new ForbiddenError("Catalog import requires company-wide catalog authority.");
  }
  return kind;
}

export async function importTemplate(actor, name) {
  const kind = kindOf(name, actor);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Import");
  sheet.columns = kind.headers.map((h) => ({ header: h, key: h, width: 24 }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const help = addSheet(workbook, "Instructions", { brand: await branding(), title: `${kind.label} import`, context: "Fill the Import sheet, one row per record. Existing records are never changed.",
    columns: [{ key: "c", header: "Column", width: 22 }, { key: "d", header: "How to fill it", width: 90 }] });
  kind.headers.forEach((h, i) => addRow(help, [h, kind.help[i]]));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function readRows(buffer, kind) {
  assertBoundedZip(buffer);
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer, { ignoreNodes: ["dataValidations"] }); } catch { throw new ValidationError("The workbook could not be parsed as .xlsx."); }
  const sheet = workbook.getWorksheet("Import") || workbook.worksheets[0];
  if (!sheet) throw new ValidationError("The workbook has no Import sheet.");
  if (sheet.actualRowCount - 1 > MAX_ROWS) throw new ValidationError(`Imports are limited to ${MAX_ROWS} rows.`);
  const actual = kind.headers.map((_h, i) => String(sheet.getRow(1).getCell(i + 1).text || "").trim());
  if (actual.some((h, i) => h !== kind.headers[i])) throw new ValidationError("The headers don't match the D-SET template. Download it again.", { expectedHeaders: kind.headers });
  const rows = [];
  for (let n = 2; n <= sheet.actualRowCount; n += 1) {
    const values = kind.headers.map((h, i) => norm(plainCell(sheet.getRow(n).getCell(i + 1), n, h)));
    if (values.every((v) => v === "")) continue;
    rows.push({ rowNumber: n, values: Object.fromEntries(kind.headers.map((h, i) => [h, values[i]])), errors: [] });
  }
  if (!rows.length) throw new ValidationError("The workbook has no rows to import.");
  return rows;
}

// Validates every row against scope, references, the file itself and what
// already exists; returns rows with errors and resolved ids.
async function validate(actor, name, rows, db = pool) {
  const scope = employeeSiteFilter(actor);
  const sites = new Map((await db.query("SELECT id, code FROM sites WHERE is_active AND ($1::uuid IS NULL OR id = $1)", [scope])).rows.map((s) => [s.code.toUpperCase(), s.id]));
  const seen = new Set();
  const siteOf = (row) => {
    const id = sites.get(row.values["Site Code"].toUpperCase());
    if (!id) row.errors.push("Unknown or inactive site code, or outside your site.");
    return id;
  };
  const required = (row, ...cols) => cols.forEach((c) => { if (!row.values[c]) row.errors.push(`${c} is required.`); });
  const dup = (row, k, label) => { if (seen.has(k)) row.errors.push(`Duplicate ${label} in this file.`); seen.add(k); };
  const exists = async (sql, params) => (await db.query(sql, params)).rowCount > 0;
  for (const row of rows) {
    const v = row.values;
    if (name === "departments") {
      required(row, "Site Code", "Department Name");
      row.siteId = siteOf(row);
      dup(row, key(v["Site Code"], v["Department Name"]), "department");
      if (row.siteId && await exists("SELECT 1 FROM departments WHERE site_id = $1 AND lower(name) = lower($2)", [row.siteId, v["Department Name"]])) row.errors.push("This department already exists.");
    } else if (name === "positions") {
      required(row, "Site Code", "Position Code", "Position Name");
      row.siteId = siteOf(row);
      dup(row, key(v["Site Code"], v["Position Code"]), "position code");
      if (row.siteId) {
        if (await exists("SELECT 1 FROM positions WHERE site_id = $1 AND (lower(code) = lower($2) OR lower(name) = lower($3))", [row.siteId, v["Position Code"], v["Position Name"]])) row.errors.push("A position with this code or name already exists.");
        if (v["Department Name"]) {
          row.departmentId = (await db.query("SELECT id FROM departments WHERE site_id = $1 AND lower(name) = lower($2) AND is_active", [row.siteId, v["Department Name"]])).rows[0]?.id;
          if (!row.departmentId) row.errors.push("Unknown department at this site.");
        }
      }
    } else if (name === "employment_types") {
      required(row, "Code", "Name");
      dup(row, key(v.Code), "code");
      if (await exists("SELECT 1 FROM employment_types WHERE lower(code) = lower($1) OR lower(name) = lower($2)", [v.Code, v.Name])) row.errors.push("An employment type with this code or name already exists.");
    } else if (name === "drivers") {
      required(row, "Site Code", "Name", "Phone");
      row.siteId = siteOf(row);
      if (v["Licence Number"]) dup(row, key(v["Site Code"], "L", v["Licence Number"]), "licence number");
      if (v.CNIC) dup(row, key(v["Site Code"], "C", v.CNIC), "CNIC");
      if (v["Licence Expiry"] && !isoDate(v["Licence Expiry"])) row.errors.push("Licence Expiry must be a date (YYYY-MM-DD).");
      if (v["Driver Type"] && !(await exists("SELECT 1 FROM driver_types WHERE code = upper($1) AND is_active", [v["Driver Type"]]))) row.errors.push("Unknown or archived driver type.");
      if (row.siteId && v["Licence Number"] && await exists("SELECT 1 FROM drivers WHERE site_id = $1 AND lower(licence_number) = lower($2)", [row.siteId, v["Licence Number"]])) row.errors.push("A driver with this licence number already exists.");
    } else if (name === "vehicles") {
      required(row, "Site Code", "Registration Number");
      row.siteId = siteOf(row);
      dup(row, key(v["Site Code"], v["Registration Number"]), "registration number");
      if (v["Vehicle Type"] && !(await exists("SELECT 1 FROM vehicle_types WHERE code = upper($1) AND is_active", [v["Vehicle Type"]]))) row.errors.push("Unknown or archived vehicle type.");
      if (row.siteId && await exists("SELECT 1 FROM vehicles WHERE site_id = $1 AND lower(registration_number) = lower($2)", [row.siteId, v["Registration Number"]])) row.errors.push("This vehicle already exists.");
    } else if (name === "catalog") {
      required(row, "Site Code", "Department Name", "Item Name", "Default Unit Code");
      row.siteId = siteOf(row);
      if (row.siteId) {
        row.departmentId = (await db.query("SELECT id FROM departments WHERE site_id = $1 AND lower(name) = lower($2) AND is_active", [row.siteId, v["Department Name"]])).rows[0]?.id;
        if (!row.departmentId) row.errors.push("Unknown department at this site.");
      }
      row.uomId = (await db.query("SELECT id FROM units_of_measure WHERE lower(code) = lower($1) AND is_active", [v["Default Unit Code"]])).rows[0]?.id;
      if (!row.uomId) row.errors.push("Unknown or archived unit of measure.");
      // An existing item (or the item a merged duplicate now points to) is reused; an archived one must be restored first.
      const item = (await db.query("SELECT COALESCE(merged_into_id, id) AS id, merged_into_id IS NULL AND NOT is_active AS archived FROM company_items WHERE lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower($1)", [v["Item Name"]])).rows[0];
      if (item?.archived) row.errors.push("This company item is archived. Restore it first.");
      row.itemId = item?.id ?? null;
      dup(row, key(v["Site Code"], v["Department Name"], v["Item Name"]), "catalog entry");
      if (row.departmentId && row.itemId && await exists("SELECT 1 FROM department_material_catalog WHERE department_id = $1 AND company_item_id = $2", [row.departmentId, row.itemId])) row.errors.push("This item is already in that department's catalog.");
    }
  }
  return rows;
}

async function insertRow(client, actor, name, row) {
  const v = row.values;
  const q = (sql, params) => client.query(sql, params);
  if (name === "departments") return q("INSERT INTO departments (site_id, name) VALUES ($1, $2)", [row.siteId, v["Department Name"]]);
  if (name === "positions") return q("INSERT INTO positions (site_id, code, name, department_id) VALUES ($1, $2, $3, $4)", [row.siteId, v["Position Code"], v["Position Name"], row.departmentId ?? null]);
  if (name === "employment_types") return q("INSERT INTO employment_types (code, name) VALUES ($1, $2)", [v.Code, v.Name]);
  if (name === "drivers") return q(
    "INSERT INTO drivers (site_id, name, phone, cnic, licence_number, licence_expiry, company, driver_type, created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE(upper($8),'COMPANY'),$9)",
    [row.siteId, v.Name, v.Phone, v.CNIC || null, v["Licence Number"] || null, isoDate(v["Licence Expiry"]) || null, v.Company || null, v["Driver Type"] || null, actor.id]);
  if (name === "vehicles") return q(
    "INSERT INTO vehicles (site_id, registration_number, vehicle_type, make, model, color, owner_company, created_by_user_id) VALUES ($1,$2,COALESCE(upper($3),'OTHER'),$4,$5,$6,$7,$8)",
    [row.siteId, v["Registration Number"], v["Vehicle Type"] || null, v.Make || null, v.Model || null, v.Color || null, v["Owner Company"] || null, actor.id]);
  if (name === "catalog") {
    const itemId = row.itemId ?? (await q(
      `INSERT INTO company_items (name, created_by_user_id) VALUES ($1, $2)
       ON CONFLICT ((lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')))) DO UPDATE SET name = company_items.name RETURNING id`, [v["Item Name"], actor.id])).rows[0].id;
    return q("INSERT INTO department_material_catalog (department_id, company_item_id, default_uom_id, created_by_user_id) VALUES ($1,$2,$3,$4)", [row.departmentId, itemId, row.uomId, actor.id]);
  }
  return null;
}

export async function runImport(actor, name, buffer, { apply }) {
  const kind = kindOf(name, actor);
  const rows = await validate(actor, name, await readRows(buffer, kind));
  const strip = (r) => ({ rowNumber: r.rowNumber, values: r.values, errors: r.errors });
  const valid = rows.every((r) => r.errors.length === 0);
  if (!apply) return { valid, rows: rows.map(strip) };
  if (!valid) throw new ValidationError("The workbook has errors; nothing was imported.", { valid, rows: rows.map(strip) });
  await withTransaction(async (client) => {
    for (const row of rows) await insertRow(client, actor, name, row);
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "MASTER_DATA_IMPORTED", metadata: { kind: name, rows: rows.length } });
  }).catch((error) => {
    if (error?.code === "23505") throw new ConflictError("A record in this workbook was created by someone else while importing. Preview again.");
    if (error?.code === "23503") throw new ValidationError("A referenced option or record is no longer available. Preview again.");
    throw error;
  });
  return { imported: rows.length };
}

// --- routes (authenticated CMS router) -------------------------------------
export const masterDataImportRouter = Router();
masterDataImportRouter.get("/imports", asyncHandler(async (req, res) => {
  const kinds = Object.entries(KINDS).filter(([, k]) => req.user.permissions.has(k.permission)).map(([id, k]) => ({ id, label: k.label, headers: k.headers }));
  res.set("Cache-Control", "no-store").json({ success: true, data: kinds });
}));
masterDataImportRouter.get("/imports/:kind/template", asyncHandler(async (req, res) => {
  const buffer = await importTemplate(req.user, req.params.kind);
  res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${req.params.kind}-import-template.xlsx"`, "Cache-Control": "no-store" });
  res.send(buffer);
}));
masterDataImportRouter.post("/imports/:kind", xlsxUpload, asyncHandler(async (req, res) => {
  const data = await runImport(req.user, req.params.kind, uploadedWorkbook(req), { apply: req.query.mode === "apply" });
  res.set("Cache-Control", "no-store").status(200).json({ success: true, data });
}));
