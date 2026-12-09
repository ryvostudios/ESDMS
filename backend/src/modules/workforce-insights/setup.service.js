import { z } from "zod";
import { enrolledOn, submissionStatus } from "../attendance/attendance.read-model.js";
import { expiringLeave, withoutLeaveAllocation } from "../leave/leave.read-model.js";
import { rotationSummary } from "../rotation/rotation.read-model.js";
import { employeesInScope } from "../workforce/workforce.read-model.js";
import { addDays, parse, siteScope, sources, timezone, today } from "./insights.scope.js";

// HR setup and exceptions (docs/v2/DASHBOARDS.md §Setup). Read-only: every
// issue links to the existing workflow that resolves it; nothing here
// enrolls anyone or assigns a policy.

const schema = z.object({ siteId: z.string().uuid().optional(), departmentId: z.string().uuid().optional(), issue: z.string().max(40).optional() }).strict();
export const ISSUES = {
  attendance_not_enrolled: { label: "Not enrolled in attendance", fix: "/attendance/settings", module: "attendance" },
  rotation_no_policy: { label: "No rotation policy", fix: "/workforce/rotation", module: "rotation" },
  rotation_opening_pending: { label: "Rotation opening balance not confirmed", fix: "/workforce/rotation", module: "rotation" },
  rotation_legacy: { label: "Legacy rotation balance needs reconciliation", fix: "/workforce/rotation", module: "rotation" },
  rotation_conflict: { label: "Rotation entitlement conflict after an attendance correction", fix: "/workforce/rotation", module: "rotation" },
  leave_no_allocation: { label: "No current leave allocation", fix: "/workforce/leave-admin", module: "leave" },
  expiring_soon: { label: "Entitlement expiring within 30 days", fix: "/workforce/rotation", module: "rotation" },
};

export async function setupExceptions(actor, query) {
  const f = parse(schema, query);
  const siteId = siteScope(actor, "workforce_insights.setup", f.siteId);
  const date = today();
  const src = await sources(siteId);
  const employees = await employeesInScope({ siteId, departmentId: f.departmentId, date }, timezone());
  const ids = employees.map((e) => e.employee_id);
  const [enrolled, rotation, leave, expiringL, missing] = await Promise.all([
    src.attendance ? enrolledOn(ids, date) : null,
    src.rotation ? rotationSummary(ids, date, addDays(date, 30)) : null,
    src.leave ? withoutLeaveAllocation(ids, date) : null,
    src.leave ? expiringLeave(ids, date, addDays(date, 30)) : [],
    src.attendance && siteId ? submissionStatus(siteId, addDays(date, -13), addDays(date, -1), f.departmentId ?? null) : null,
  ]);
  const rot = new Map((rotation ?? []).map((r) => [r.employee_id, r]));
  const noLeave = new Set(leave?.missing ?? []);
  const expiring = new Set(expiringL.map((x) => x.employee_id));
  const rows = employees.map((e) => {
    const issues = [];
    if (enrolled && !enrolled.has(e.employee_id)) issues.push("attendance_not_enrolled");
    const r = rot.get(e.employee_id);
    if (r) {
      if (r.setup === "NOT_ENROLLED") issues.push("rotation_no_policy");
      if (r.setup === "OPENING_PENDING") issues.push("rotation_opening_pending");
      if (r.legacy_entries > 0 && r.setup !== "ACTIVE") issues.push("rotation_legacy");
      if (r.flags > 0) issues.push("rotation_conflict");
      if (r.expiring_units > 0) expiring.add(e.employee_id);
    }
    if (leave && leave.metered > 0 && noLeave.has(e.employee_id)) issues.push("leave_no_allocation");
    if (expiring.has(e.employee_id)) issues.push("expiring_soon");
    return { employeeId: e.employee_id, employeeCode: e.employee_code, name: e.full_legal_name, department: e.department_name, site: e.site_name, issues, complete: issues.length === 0 };
  });
  const counts = Object.fromEntries(Object.keys(ISSUES).map((k) => [k, rows.filter((r) => r.issues.includes(k)).length]));
  return {
    date, siteId, sources: src, issueTypes: ISSUES, counts,
    total: rows.length, complete: rows.filter((r) => r.complete).length,
    missingSubmissions: missing ? missing.filter((m) => m.state !== "finalized") : null,
    employees: rows.filter((r) => (f.issue ? r.issues.includes(f.issue) : !r.complete)).slice(0, 500),
  };
}
