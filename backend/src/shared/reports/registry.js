import { providers as backup } from "../../modules/backup/backup.reports.js";
import { providers as attendance } from "../../modules/attendance/attendance.reports.js";
import { providers as leave } from "../../modules/leave/leave.reports.js";
import { providers as rotation } from "../../modules/rotation/rotation.reports.js";
import { providers as workforce } from "../../modules/workforce/workforce.reports.js";
import { providers as insights } from "../../modules/workforce-insights/insights.reports.js";
import { providers as gatePass } from "../../modules/gate-pass/gate-pass.reports.js";
import { providers as fleet } from "../../modules/fleet/fleet.reports.js";
import { providers as materials } from "../../modules/material-catalog/material-catalog.reports.js";
import { providers as procurement } from "../../modules/procurement/procurement.reports.js";
import { providers as demand } from "../../modules/material-demand/material-demand.reports.js";
import { providers as receiving } from "../../modules/receiving/receiving.reports.js";
import { providers as administration } from "../../modules/users/users.reports.js";
import { providers as system } from "../../modules/cms/cms.reports.js";
import { providers as notifications } from "../notifications/notifications.reports.js";
import { getModule } from "../modules/module-registry.js";
import { validateDeclaration } from "./filters.js";

// Report registry (docs/v2/REPORTS.md §3). Trusted code only: each module
// exports `providers` from <module>.reports.js and a new module adds one
// import line here. Definitions are validated when the server starts, so a
// broken definition fails fast instead of at download time.

export const CATEGORIES = Object.freeze({
  MY: "My reports", WORKFORCE: "Workforce", ATTENDANCE: "Attendance", LEAVE: "Leave", ROTATION: "Rotation",
  INSIGHTS: "Workforce insights", GATE_PASS: "Gate Pass", FLEET: "Fleet", MATERIALS: "Material management",
  PROCUREMENT: "Procurement", RECEIVING: "Receiving", ADMINISTRATION: "Administration", SECURITY_AUDIT: "Security and audit",
  NOTIFICATIONS: "Notifications",
});
// Shown as "planned" text only; no reports are registered for them.
export const PLANNED_CATEGORIES = Object.freeze({});
export const CONFIDENTIALITY = Object.freeze(["INTERNAL", "CONFIDENTIAL", "RESTRICTED"]);

export function validateProvider(p) {
  const fail = (why) => { throw new Error(`Report "${p?.id ?? "?"}": ${why}`); };
  if (!p || typeof p !== "object") fail("not an object");
  if (!/^[a-z_]+\.[a-z0-9-]+$/.test(p.id ?? "")) fail("id must be <module>.<key>");
  const module = getModule(p.module);
  if (!module || module.status !== "implemented") fail(`unknown or unimplemented module ${p.module}`);
  if (!p.id.startsWith(`${p.module}.`)) fail("id must start with its module id");
  if (!CATEGORIES[p.category]) fail(`unknown category ${p.category}`);
  if (typeof p.title !== "string" || p.title.length < 3 || p.title.length > 80) fail("title");
  if (typeof p.description !== "string" || p.description.length < 10) fail("description");
  if (!CONFIDENTIALITY.includes(p.confidentiality)) fail("confidentiality");
  if (!Array.isArray(p.permissions) || !p.permissions.length || p.permissions.some((c) => !/^[a-z_]+\.[a-z0-9_.]+$/.test(c))) fail("permissions");
  if (p.requires && (!Array.isArray(p.requires) || p.requires.some((c) => !/^[a-z_]+\.[a-z0-9_.]+$/.test(c)))) fail("requires");
  if (typeof p.render !== "function") fail("render");
  if (p.self && p.filters?.employeeId) fail("self-service reports always use the signed-in employee; they can't take employeeId");
  validateDeclaration(p.filters ?? {});
  return p;
}

export function buildRegistry(list) {
  const seen = new Set();
  for (const p of list) {
    validateProvider(p);
    if (seen.has(p.id)) throw new Error(`Duplicate report id ${p.id}`);
    seen.add(p.id);
  }
  return list.map((p) => Object.freeze({ formats: ["XLSX"], filters: {}, scopes: [], ...p }));
}

export const PROVIDERS = buildRegistry([
  ...workforce, ...attendance, ...leave, ...rotation, ...insights, ...gatePass, ...fleet, ...materials,
  ...procurement, ...demand, ...receiving, ...administration, ...system, ...notifications, ...backup,
]);
export const providerById = (id) => PROVIDERS.find((p) => p.id === id) ?? null;
