import { ForbiddenError } from "../../shared/errors/app-error.js";

// Who may see or act on attendance WHERE (docs/v2/ATTENDANCE.md §Access).
// Permissions say WHAT; site and department scope is enforced here, on every
// request. Explicit DENY is already applied to actor.permissions.

const SITE_LEVEL = [
  "attendance.view_site", "attendance.mark", "attendance.finalize", "attendance.correct",
  "attendance.corrections.review", "attendance.eligibility.manage", "attendance.policy.manage",
  "attendance.export", "attendance.audit.view",
];

export function hasCompanyWideAttendance(actor) {
  return actor.role === "CEO" || actor.permissions.has("attendance.view_all");
}

// The scope for reading a site's attendance: { siteId, departmentId|null },
// or a ForbiddenError. departmentId limits department-only viewers.
export function readScope(actor, siteId) {
  if (hasCompanyWideAttendance(actor)) return { siteId, departmentId: null };
  if (siteId !== actor.siteId) throw new ForbiddenError("Attendance is limited to your assigned site.");
  if (SITE_LEVEL.some((code) => actor.permissions.has(code))) return { siteId, departmentId: null };
  if (actor.permissions.has("attendance.view_department") && actor.departmentId) return { siteId, departmentId: actor.departmentId };
  throw new ForbiddenError();
}

// Acting at a site (marking, finalizing, reviewing, amending): the permission
// AND the site. Only the CEO acts at every site; company-wide viewers don't
// gain the right to change other sites' attendance.
export function assertActAtSite(actor, siteId, permission) {
  if (!actor.permissions.has(permission)) throw new ForbiddenError();
  if (actor.role !== "CEO" && siteId !== actor.siteId) throw new ForbiddenError("You can only do this for your assigned site.");
}

export function assertNotOwnRecord(actor, employeeId) {
  if (actor.employeeId && actor.employeeId === employeeId) {
    throw new ForbiddenError("You can't change or approve your own attendance.");
  }
}
