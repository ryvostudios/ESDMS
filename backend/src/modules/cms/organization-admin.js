// D-SET V2.1 Phase C: configurable option lists, sites and units of measure.
// Integrity lives in the database (migration 1787460000000): option values are
// foreign keys (an option in use cannot be deleted), archived options are
// refused for new values by trigger, and site / unit references are RESTRICT.
import { Router } from "express";
import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { mutateConfiguration } from "../../shared/audit/configuration-audit.js";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";

export const OPTION_LISTS = Object.freeze({
  gate_pass_purpose: { table: "gate_pass_purposes", label: "Gate pass purposes" },
  vehicle_type: { table: "vehicle_types", label: "Vehicle types" },
  driver_type: { table: "driver_types", label: "Driver types" },
  ipo_cancellation_category: { table: "ipo_cancellation_categories", label: "IPO cancellation categories" },
  receipt_discrepancy_type: { table: "receipt_discrepancy_types", label: "Receiving discrepancy types" },
  demand_exclusion_category: { table: "demand_exclusion_categories", label: "Demand line exclusion categories" },
  contract_type: { table: "contract_types", label: "Contract types" },
  separation_reason: { table: "separation_reasons", label: "Employee separation reasons" },
});

const CODE = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Use 2–40 capital letters, digits or underscores, starting with a letter.");
const LABEL = z.string().trim().min(1).max(80);
const createOptionSchema = z.object({ code: CODE, label: LABEL, sortOrder: z.number().int().min(0).max(100000).optional() }).strict();
const updateOptionSchema = z.object({ label: LABEL.optional(), sortOrder: z.number().int().min(0).max(100000).optional() }).strict();
const createSiteSchema = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, "Use 2–20 capital letters, digits or hyphens."), name: z.string().trim().min(2).max(150) }).strict();
const renameSchema = z.object({ name: z.string().trim().min(1).max(150) }).strict();
const createUnitSchema = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(100) }).strict();

function parse(schema, body) {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new ValidationError("Invalid request.", parsed.error.flatten());
  return parsed.data;
}
function listOf(key) {
  const list = Object.hasOwn(OPTION_LISTS, key) ? OPTION_LISTS[key] : null;
  if (!list) throw new NotFoundError("Unknown option list.");
  return list;
}
const inUse = (what) => (error) => {
  if (error?.code === "23503") throw new ConflictError(`This ${what} is in use by existing records. Archive it instead.`);
  if (error?.code === "23505") throw new ConflictError(`A ${what} with this code or name already exists.`);
  throw error;
};
const toOption = (row) => ({ code: row.code, label: row.label, sortOrder: row.sort_order, isActive: row.is_active, isSystem: row.is_system });

// --- option lists -----------------------------------------------------------
export async function readOptions(key) {
  const { table } = listOf(key);
  const { rows } = await pool.query(`SELECT code, label, sort_order, is_active, is_system FROM ${table} ORDER BY sort_order, label`);
  return rows.map(toOption);
}

async function changeOption(actor, key, code, operation, mutate) {
  const { table } = listOf(key);
  return withTransaction(async (client) => {
    const before = code ? (await client.query(`SELECT * FROM ${table} WHERE code = $1 FOR UPDATE`, [code])).rows[0] : null;
    if (code && !before) throw new NotFoundError("Option not found.");
    if (before?.is_system && ["archive", "delete"].includes(operation)) {
      throw new ConflictError("This option is used by D-SET's own rules and cannot be archived or deleted.");
    }
    const row = await mutate(client, table, before);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "BUSINESS_OPTION_CHANGED",
      metadata: { list: key, code: row?.code ?? code, operation, before: before ? toOption(before) : null, after: row ? toOption(row) : null },
    });
    return row ? toOption(row) : { code, deleted: true };
  }).catch(inUse("option"));
}

const createOption = (actor, key, input) => changeOption(actor, key, null, "create", async (client, table) =>
  (await client.query(
    `INSERT INTO ${table} (code, label, sort_order) VALUES ($1, $2, COALESCE($3, (SELECT COALESCE(max(sort_order), 0) + 10 FROM ${table}))) RETURNING *`,
    [input.code, input.label, input.sortOrder ?? null])).rows[0]);
const updateOption = (actor, key, code, input) => changeOption(actor, key, code, "update", async (client, table, before) =>
  (await client.query(`UPDATE ${table} SET label = $2, sort_order = $3, updated_at = now() WHERE code = $1 RETURNING *`,
    [code, input.label ?? before.label, input.sortOrder ?? before.sort_order])).rows[0]);
const setOptionActive = (actor, key, code, active) => changeOption(actor, key, code, active ? "restore" : "archive", async (client, table) =>
  (await client.query(`UPDATE ${table} SET is_active = $2, updated_at = now() WHERE code = $1 RETURNING *`, [code, active])).rows[0]);
const deleteOption = (actor, key, code) => changeOption(actor, key, code, "delete", async (client, table) => {
  await client.query(`DELETE FROM ${table} WHERE code = $1`, [code]);
  return null;
});

// --- sites --------------------------------------------------------------------
// The site code is immutable: it appears on issued documents and in imports.
async function siteUsage(siteId, executor = pool) {
  const { rows } = await executor.query(
    `SELECT (SELECT count(*) FROM employees WHERE primary_site_id = $1 AND status IN ('ACTIVE','INACTIVE'))::int AS employees,
            (SELECT count(*) FROM users WHERE site_id = $1 AND is_active)::int AS users,
            (SELECT count(*) FROM sites WHERE is_active AND id <> $1)::int AS other_active_sites`, [siteId]);
  return rows[0];
}
export async function listSites() {
  const { rows } = await pool.query(
    `SELECT s.id, s.code, s.name, s.is_active, s.created_at,
            (SELECT count(*) FROM employees e WHERE e.primary_site_id = s.id AND e.status IN ('ACTIVE','INACTIVE'))::int AS active_employees,
            (SELECT count(*) FROM users u WHERE u.site_id = s.id AND u.is_active)::int AS active_users
       FROM sites s ORDER BY s.is_active DESC, s.name`);
  return rows;
}
const createSite = (actor, input) => mutateConfiguration(actor, "sites", null, async (client) =>
  (await client.query("INSERT INTO sites (code, name) VALUES ($1, $2) RETURNING id, code, name, is_active", [input.code, input.name])).rows[0])
  .catch(inUse("site"));
const renameSite = (actor, id, input) => mutateConfiguration(actor, "sites", id, async (client) => {
  const row = (await client.query("UPDATE sites SET name = $2, updated_at = now() WHERE id = $1 RETURNING id, code, name, is_active", [id, input.name])).rows[0];
  if (!row) throw new NotFoundError("Site not found.");
  return row;
}).catch(inUse("site"));
const setSiteActive = (actor, id, active) => mutateConfiguration(actor, "sites", id, async (client) => {
  if (!active) {
    const usage = await siteUsage(id, client);
    if (usage.employees || usage.users) {
      throw new ConflictError(`This site still has ${usage.employees} current employee(s) and ${usage.users} active user account(s). Move or deactivate them first.`, usage);
    }
    if (!usage.other_active_sites) throw new ConflictError("D-SET must keep at least one active site.");
  }
  const row = (await client.query("UPDATE sites SET is_active = $2, updated_at = now() WHERE id = $1 RETURNING id, code, name, is_active", [id, active])).rows[0];
  if (!row) throw new NotFoundError("Site not found.");
  return row;
});
const deleteSite = (actor, id) => mutateConfiguration(actor, "sites", id, async (client) => {
  const { rowCount } = await client.query("DELETE FROM sites WHERE id = $1", [id]);
  if (!rowCount) throw new NotFoundError("Site not found.");
  return { id };
}).catch(inUse("site"));

// --- units of measure ------------------------------------------------------------
export async function listUnits() {
  const { rows } = await pool.query(
    `SELECT u.id, u.code, u.name, u.is_active,
            (SELECT count(*) FROM department_material_catalog c WHERE c.default_uom_id = u.id)::int AS catalog_uses
       FROM units_of_measure u ORDER BY u.is_active DESC, u.name`);
  return rows;
}
const createUnit = (actor, input) => mutateConfiguration(actor, "units_of_measure", null, async (client) =>
  (await client.query("INSERT INTO units_of_measure (code, name) VALUES ($1, $2) RETURNING id, code, name, is_active", [input.code, input.name])).rows[0])
  .catch(inUse("unit of measure"));
const renameUnit = (actor, id, input) => mutateConfiguration(actor, "units_of_measure", id, async (client) => {
  const row = (await client.query("UPDATE units_of_measure SET name = $2, updated_at = now() WHERE id = $1 RETURNING id, code, name, is_active", [id, input.name])).rows[0];
  if (!row) throw new NotFoundError("Unit of measure not found.");
  return row;
}).catch(inUse("unit of measure"));
// Archiving only hides the unit from new catalog choices; existing catalog
// entries and historical demand lines keep it.
const setUnitActive = (actor, id, active) => mutateConfiguration(actor, "units_of_measure", id, async (client) => {
  const row = (await client.query("UPDATE units_of_measure SET is_active = $2, updated_at = now() WHERE id = $1 RETURNING id, code, name, is_active", [id, active])).rows[0];
  if (!row) throw new NotFoundError("Unit of measure not found.");
  return row;
});
const deleteUnit = (actor, id) => mutateConfiguration(actor, "units_of_measure", id, async (client) => {
  const { rowCount } = await client.query("DELETE FROM units_of_measure WHERE id = $1", [id]);
  if (!rowCount) throw new NotFoundError("Unit of measure not found.");
  return { id };
}).catch(inUse("unit of measure"));

// --- routes (mounted inside the authenticated CMS router) -------------------
const reply = (fn, status = 200) => asyncHandler(async (req, res) => { res.set("Cache-Control", "no-store"); res.status(status).json({ success: true, data: await fn(req) }); });
export const organizationAdminRouter = Router();
const r = organizationAdminRouter;
r.param("siteId", validateUuidParam("siteId"));
r.param("unitId", validateUuidParam("unitId"));

// Labels are non-confidential reference data every signed-in user's forms need.
r.get("/options/:listKey", reply((req) => readOptions(req.params.listKey)));
const OPT = requirePermission("business_options.manage");
r.get("/option-lists", OPT, reply(() => Object.entries(OPTION_LISTS).map(([key, { label }]) => ({ key, label }))));
r.post("/option-lists/:listKey", OPT, reply((req) => createOption(req.user, req.params.listKey, parse(createOptionSchema, req.body)), 201));
r.patch("/option-lists/:listKey/:code", OPT, reply((req) => updateOption(req.user, req.params.listKey, req.params.code, parse(updateOptionSchema, req.body))));
r.post("/option-lists/:listKey/:code/archive", OPT, reply((req) => setOptionActive(req.user, req.params.listKey, req.params.code, false)));
r.post("/option-lists/:listKey/:code/restore", OPT, reply((req) => setOptionActive(req.user, req.params.listKey, req.params.code, true)));
r.delete("/option-lists/:listKey/:code", OPT, reply((req) => deleteOption(req.user, req.params.listKey, req.params.code)));

const SITES = requirePermission("sites.manage");
r.get("/site-admin", SITES, reply(() => listSites()));
r.post("/site-admin", SITES, reply((req) => createSite(req.user, parse(createSiteSchema, req.body)), 201));
r.patch("/site-admin/:siteId", SITES, reply((req) => renameSite(req.user, req.params.siteId, parse(renameSchema, req.body))));
r.post("/site-admin/:siteId/archive", SITES, reply((req) => setSiteActive(req.user, req.params.siteId, false)));
r.post("/site-admin/:siteId/restore", SITES, reply((req) => setSiteActive(req.user, req.params.siteId, true)));
r.delete("/site-admin/:siteId", SITES, reply((req) => deleteSite(req.user, req.params.siteId)));

const UNITS = requirePermission("units_of_measure.manage");
r.get("/units-of-measure", UNITS, reply(() => listUnits()));
r.post("/units-of-measure", UNITS, reply((req) => createUnit(req.user, parse(createUnitSchema, req.body)), 201));
r.patch("/units-of-measure/:unitId", UNITS, reply((req) => renameUnit(req.user, req.params.unitId, parse(renameSchema, req.body))));
r.post("/units-of-measure/:unitId/archive", UNITS, reply((req) => setUnitActive(req.user, req.params.unitId, false)));
r.post("/units-of-measure/:unitId/restore", UNITS, reply((req) => setUnitActive(req.user, req.params.unitId, true)));
r.delete("/units-of-measure/:unitId", UNITS, reply((req) => deleteUnit(req.user, req.params.unitId)));
