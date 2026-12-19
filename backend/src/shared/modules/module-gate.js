import { getModule, isManageable, MODULES } from "./module-registry.js";
import { restrictedStateRows } from "./module-state.repository.js";
import { ModuleReadOnlyError, ModuleUnavailableError } from "../errors/app-error.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function moduleRefusal(module, state, method) {
  const details = { moduleId: module.id, state };
  if (state === "DISABLED") {
    return new ModuleUnavailableError(`${module.name} is turned off. Contact your IT administrator if you need it.`, details);
  }
  if (state === "MAINTENANCE") {
    return new ModuleUnavailableError(`${module.name} is under maintenance. Please try again later.`, details);
  }
  if (state === "READ_ONLY" && !SAFE_METHODS.has(method)) {
    return new ModuleReadOnlyError(`${module.name} is read-only right now. You can view records but not change them.`, details);
  }
  return null;
}

// Mounted in front of a module's routers in app.js. The company-wide state is
// enforced here, before authentication, so it also covers public endpoints.
// Site rows need the caller's site, so they are queued on the request and
// enforced by authenticate() as soon as req.user is known. Evaluated on every
// request, so a state change applies immediately to existing sessions.
export function moduleGate(moduleId) {
  const module = getModule(moduleId);
  if (!isManageable(module)) throw new Error(`moduleGate: "${moduleId}" is not a manageable implemented module.`);

  return async function gate(req, res, next) {
    try {
      const rows = (await restrictedStateRows()).filter((row) => row.module_id === moduleId);
      const company = rows.find((row) => row.site_id === null)?.state ?? "ENABLED";
      const refusal = moduleRefusal(module, company, req.method);
      if (refusal) return next(refusal);
      const siteRows = rows.filter((row) => row.site_id !== null);
      if (siteRows.length) (req.moduleSiteGates ??= []).push({ module, siteRows });
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

// Called by authenticate() after req.user is set.
export function siteGateRefusal(req) {
  for (const { module, siteRows } of req.moduleSiteGates ?? []) {
    const row = siteRows.find((candidate) => candidate.site_id === req.user.siteId);
    const refusal = row && moduleRefusal(module, row.state, req.method);
    if (refusal) return refusal;
  }
  return null;
}

// Background jobs for a module that is company-wide DISABLED or in
// MAINTENANCE stay queued (never voided) until it is available again.
// READ_ONLY modules keep finishing work that was already committed.
export async function pausedEntityTypes(executor) {
  const rows = await restrictedStateRows(executor);
  const paused = new Set(
    rows.filter((row) => row.site_id === null && (row.state === "DISABLED" || row.state === "MAINTENANCE")).map((row) => row.module_id),
  );
  return MODULES.filter((module) => paused.has(module.id)).flatMap((module) => module.notifications.entityTypes);
}
