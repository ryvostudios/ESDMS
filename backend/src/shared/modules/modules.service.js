import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../db/with-transaction.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, ValidationError } from "../errors/app-error.js";
import {
  MODULES, STATES, dependencyProblems, dependentsOf, effectiveStates, getModule, isManageable,
} from "./module-registry.js";
import { allStateRows, restrictedStateRows, upsertState } from "./module-state.repository.js";
import { hasCompanyWideAdministration } from "../authorization/platform-authority.js";

const changeSchema = z.object({
  moduleId: z.string().min(1).max(64),
  siteId: z.string().uuid().nullable(),
  state: z.enum(STATES),
});
export const planSchema = z.object({ changes: z.array(changeSchema).min(1).max(30) }).strict();
export const applySchema = planSchema.extend({
  reason: z.string().trim().min(3).max(500),
  // The UI shows the impact first; the request must state it was confirmed.
  confirmed: z.literal(true),
}).strict();

export function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) throw new ValidationError("Invalid module change request.", z.flattenError(result.error));
  return result.data;
}

// Company-wide module control is a company-wide authority; anyone else with
// modules.manage is limited to their own site.
export function canManageCompanyWide(actor) {
  return hasCompanyWideAdministration(actor);
}

function publicModule(module) {
  const { outstandingWork: _outstanding, ...rest } = module;
  return rest;
}

// What a signed-in user's client needs: every module's effective state at
// the user's own site. No reasons, actors or other sites.
export async function statesForUser(user) {
  const states = effectiveStates(await restrictedStateRows(), user.siteId);
  return MODULES.map((module) => ({
    id: module.id, name: module.name, category: module.category, core: module.core,
    status: module.status, state: states[module.id], navigation: module.navigation,
  }));
}

async function outstanding(module, siteId, executor = pool) {
  if (!module.outstandingWork) return 0;
  const { rows } = await executor.query(module.outstandingWork.sql, [siteId]);
  return rows[0].n;
}

async function queuedJobs(module, executor = pool) {
  if (!module.notifications.entityTypes.length) return 0;
  const { rows } = await executor.query(
    `SELECT count(*)::int AS n FROM notification_outbox
      WHERE status IN ('PENDING','FAILED') AND entity_type = ANY($1::text[])`,
    [module.notifications.entityTypes],
  );
  return rows[0].n;
}

export async function adminOverview(actor) {
  const scopeSiteId = canManageCompanyWide(actor) ? null : actor.siteId;
  const rows = (await allStateRows()).filter((row) => scopeSiteId === null || row.site_id === null || row.site_id === scopeSiteId);
  const company = effectiveStates(rows, null);
  const history = await pool.query(
    `SELECT g.created_at, g.metadata, u.full_name AS actor
       FROM governance_audit_log g JOIN users u ON u.id = g.actor_user_id
      WHERE g.action = 'MODULE_STATE_CHANGED' AND ($1::uuid IS NULL OR g.scope_site_id IS NULL OR g.scope_site_id = $1)
      ORDER BY g.created_at DESC, g.id DESC LIMIT 50`,
    [scopeSiteId],
  );
  const modules = [];
  for (const module of MODULES) {
    modules.push({
      ...publicModule(module),
      manageable: isManageable(module),
      dependents: dependentsOf(module.id),
      companyState: company[module.id],
      siteStates: rows.filter((row) => row.module_id === module.id && row.site_id !== null)
        .map((row) => ({ siteId: row.site_id, siteName: row.site_name, state: row.state, reason: row.reason, changedBy: row.changed_by, changedAt: row.changed_at })),
      lastChange: rows.find((row) => row.module_id === module.id && row.site_id === null) ?? null,
      outstandingWork: module.outstandingWork
        ? { label: module.outstandingWork.label, count: await outstanding(module, scopeSiteId) }
        : null,
    });
  }
  return { companyWideAuthority: scopeSiteId === null, scopeSiteId, modules, history: history.rows };
}

// Validates a batch against the CURRENT rows and returns everything the
// confirmation dialog must show. Never writes.
export async function planChanges(actor, changes, executor = pool) {
  const companyWide = canManageCompanyWide(actor);
  const seen = new Set();
  for (const change of changes) {
    const module = getModule(change.moduleId);
    if (!isManageable(module)) {
      throw new ValidationError(module ? `${module.name} is a protected platform component and can't be changed.` : "Unknown module.");
    }
    if (change.siteId === null && !companyWide) throw new ForbiddenError("Only a company-wide administrator can change a module for every site.");
    if (change.siteId !== null && !companyWide && change.siteId !== actor.siteId) throw new ForbiddenError("You can only change modules for your own site.");
    const key = `${change.moduleId}:${change.siteId}`;
    if (seen.has(key)) throw new ValidationError("Each module and site may appear only once in a change.");
    seen.add(key);
  }

  const current = await allStateRows(executor);
  const next = current.map(({ module_id, site_id, state }) => ({ module_id, site_id, state }));
  for (const change of changes) {
    const existing = next.find((row) => row.module_id === change.moduleId && row.site_id === change.siteId);
    if (existing) existing.state = change.state;
    else next.push({ module_id: change.moduleId, site_id: change.siteId, state: change.state });
  }

  const problems = [];
  const scopes = [null, ...new Set(next.filter((row) => row.site_id).map((row) => row.site_id))];
  for (const siteId of scopes) {
    for (const problem of dependencyProblems(effectiveStates(next, siteId))) {
      problems.push({ ...problem, siteId });
    }
  }

  const impacts = [];
  for (const change of changes) {
    const module = getModule(change.moduleId);
    const before = effectiveStates(current, change.siteId)[module.id];
    const after = effectiveStates(next, change.siteId)[module.id];
    const work = await outstanding(module, change.siteId, executor);
    if (after === "DISABLED" && before !== "DISABLED" && work > 0) {
      problems.push({
        moduleId: module.id, siteId: change.siteId,
        message: `${module.name} still has ${work} ${module.outstandingWork.label}. Make it read-only, or finish that work, before turning it off.`,
      });
    }
    impacts.push({
      moduleId: module.id, siteId: change.siteId, before, after,
      outstandingWork: work ? { label: module.outstandingWork.label, count: work } : null,
      pausedJobs: after === "DISABLED" || after === "MAINTENANCE" ? await queuedJobs(module, executor) : 0,
      dependents: dependentsOf(module.id).map((id) => getModule(id).name),
      reads: after === "READ_ONLY" ? "Records stay visible; changes are refused." : after === "ENABLED" ? "Full access, including all preserved records." : "Not available to users. Records, documents and configuration are kept and come back when it is re-enabled.",
    });
  }
  return { valid: problems.length === 0, problems, impacts };
}

const LOCK_KEY = "esdms.module_states";

export async function applyChanges(actor, { changes, reason }) {
  return withTransaction(async (client) => {
    // Serialize every module-state change: validation must see the rows it
    // is about to replace, and two coherent batches can combine incoherently.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LOCK_KEY]);
    const plan = await planChanges(actor, changes, client);
    if (!plan.valid) throw new ConflictError("This change would leave modules in an unsafe state.", { problems: plan.problems });
    for (const [index, change] of changes.entries()) {
      await upsertState(client, { ...change, reason, actorId: actor.id });
      const impact = plan.impacts[index];
      await recordGovernanceAudit(client, {
        actorUserId: actor.id,
        action: "MODULE_STATE_CHANGED",
        metadata: { moduleId: change.moduleId, siteId: change.siteId, from: impact.before, to: impact.after, reason },
      });
    }
    return plan;
  });
}
