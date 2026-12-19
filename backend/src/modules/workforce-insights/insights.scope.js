import { z } from "zod";
import config from "../../config/env.js";
import { ForbiddenError, ValidationError } from "../../shared/errors/app-error.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";

export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, "Invalid date.");
export const today = () => currentDateInAppTimezone();
export const timezone = () => config.appTimezone;

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export function parse(schema, input) {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw new ValidationError("Invalid filters.", z.flattenError(r.error));
  return r.data;
}

// The site the caller may look at: their own unless they hold company-wide
// workforce scope (CEO / workforce.all_sites). A filter outside it is refused.
export function siteScope(actor, permission, requestedSiteId) {
  if (!actor.permissions.has(permission)) throw new ForbiddenError();
  const own = employeeSiteFilter(actor);
  if (own && requestedSiteId && requestedSiteId !== own) throw new ForbiddenError("Workforce insights are limited to your assigned site.");
  return own ?? requestedSiteId ?? null;
}

const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE"]);
// Which optional sources may be read for this scope. With no site chosen the
// company-level state applies; a site's own restriction applies once chosen.
export async function sources(siteId) {
  const s = effectiveStates(await restrictedStateRows(), siteId);
  return { attendance: !UNAVAILABLE.has(s.attendance), leave: !UNAVAILABLE.has(s.leave), rotation: !UNAVAILABLE.has(s.rotation) };
}
