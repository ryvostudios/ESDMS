import authentication from "../../modules/auth/auth.module.js";
import accessGovernance from "../../modules/users/users.module.js";
import organization from "../../modules/departments/organization.module.js";
import systemAdministration from "../../modules/cms/system-administration.module.js";
import notifications from "../notifications/notifications.module.js";
import workforce from "../../modules/workforce/workforce.module.js";
import leave from "../../modules/leave/leave.module.js";
import rotation from "../../modules/rotation/rotation.module.js";
import workforceInsights from "../../modules/workforce-insights/workforce-insights.module.js";
import fleet from "../../modules/fleet/fleet.module.js";
import gatePass from "../../modules/gate-pass/gate-pass.module.js";
import materialCatalog from "../../modules/material-catalog/material-catalog.module.js";
import materialDemand from "../../modules/material-demand/material-demand.module.js";
import procurement from "../../modules/procurement/procurement.module.js";
import ipo from "../../modules/ipo/ipo.module.js";
import deliveryChallan from "../../modules/delivery-challan/delivery-challan.module.js";
import receiving from "../../modules/receiving/receiving.module.js";
import attendance from "../../modules/attendance/attendance.module.js";
import reportCenter from "../reports/report-center.module.js";

// The single, trusted list of ESDMS modules (docs/v2/MODULE_REGISTRY.md).
// Adding a module = write its <name>.module.js manifest, import it here,
// gate its routes with moduleGate(id) in app.js. Nothing is loaded from the
// database or uploaded: only lifecycle STATE is data (module_states).

export const STATES = Object.freeze(["ENABLED", "READ_ONLY", "MAINTENANCE", "DISABLED"]);
// Higher = more restrictive. The effective state for a site is the most
// restrictive of the company-wide and site rows.
const RANK = Object.freeze({ ENABLED: 0, READ_ONLY: 1, MAINTENANCE: 2, DISABLED: 3 });

const PLANNED = [
  ["backup", "Backup & Recovery", "Platform", "Scheduled encrypted backups and controlled recovery (V2 Phase 8).", []],
  ["inventory", "Inventory", "Supply Chain", "Stock ledger and balances. Not approved for this upgrade.", ["receiving"]],
  ["maintenance", "Maintenance", "Operations", "Equipment maintenance. Not approved for this upgrade.", []],
  ["hse", "HSE", "Operations", "Health, safety and environment. Not approved for this upgrade.", []],
  ["it_helpdesk", "IT Help Desk", "Platform", "IT support tickets. Not approved for this upgrade.", []],
].map(([id, name, category, description, dependsOn]) => ({
  id, name, category, description, dependsOn, status: "planned", core: false, siteScoped: false,
  apiPrefixes: [], permissionPrefixes: [], navigation: [], configuration: [], notifications: { entityTypes: [] },
}));

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export const MODULES = deepFreeze([
  authentication, accessGovernance, organization, systemAdministration, notifications,
  workforce, leave, rotation, attendance, workforceInsights, fleet, gatePass,
  materialCatalog, materialDemand, procurement, ipo, deliveryChallan, receiving, reportCenter,
  ...PLANNED,
]);

const BY_ID = new Map(MODULES.map((module) => [module.id, module]));

export function getModule(id) {
  return BY_ID.get(id) ?? null;
}

export function isManageable(module) {
  return Boolean(module) && module.status === "implemented" && !module.core;
}

export function moreRestrictive(a, b) {
  return RANK[a] >= RANK[b] ? a : b;
}

// Effective state of every module for one site, from state rows
// [{ module_id, site_id, state }]. siteId null = company-wide view.
export function effectiveStates(rows, siteId) {
  const result = {};
  for (const module of MODULES) {
    if (module.status !== "implemented") {
      result[module.id] = "NOT_IMPLEMENTED";
      continue;
    }
    let state = "ENABLED";
    if (!module.core) {
      for (const row of rows) {
        if (row.module_id === module.id && (row.site_id === null || (siteId && row.site_id === siteId))) {
          state = moreRestrictive(row.state, state);
        }
      }
    }
    result[module.id] = state;
  }
  return result;
}

// A configuration is coherent when, for every implemented module, its
// dependencies are at least as available as it needs them:
//   ENABLED requires every dependency ENABLED (it writes through them);
//   READ_ONLY requires every dependency ENABLED or READ_ONLY (it reads them).
// DISABLED/MAINTENANCE modules impose nothing. Returns human-readable problems.
export function dependencyProblems(states) {
  const problems = [];
  for (const module of MODULES) {
    const state = states[module.id];
    if (state !== "ENABLED" && state !== "READ_ONLY") continue;
    for (const depId of module.dependsOn) {
      const depState = states[depId];
      const ok = state === "ENABLED" ? depState === "ENABLED" : depState === "ENABLED" || depState === "READ_ONLY";
      if (!ok) {
        problems.push({
          moduleId: module.id,
          dependsOn: depId,
          message: `${module.name} is ${label(state)} but needs ${getModule(depId).name} to be ${state === "ENABLED" ? "enabled" : "enabled or read-only"} (it is ${label(depState)}).`,
        });
      }
    }
  }
  return problems;
}

export function dependentsOf(id) {
  return MODULES.filter((module) => module.dependsOn.includes(id)).map((module) => module.id);
}

export function moduleForEntityType(entityType) {
  return MODULES.find((module) => module.notifications.entityTypes.includes(entityType)) ?? null;
}

export function moduleForPermission(code) {
  return MODULES.find((module) => module.permissionPrefixes.some((prefix) => code.startsWith(prefix))) ?? null;
}

function label(state) {
  return String(state).toLowerCase().replace("_", "-");
}

// Static self-check, run once at import: a broken manifest fails startup
// rather than silently weakening enforcement.
for (const module of MODULES) {
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(module.id)) throw new Error(`Invalid module id "${module.id}".`);
  for (const dep of module.dependsOn) {
    if (!BY_ID.has(dep)) throw new Error(`Module "${module.id}" depends on unknown module "${dep}".`);
  }
}
if (BY_ID.size !== MODULES.length) throw new Error("Duplicate module id in the registry.");
