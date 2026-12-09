import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { allocate, balance, lockLedger, lots, planAllocations, releaseRequest, toDays } from "../../shared/entitlements/ledger.js";
import { ConflictError, ForbiddenError, ModuleUnavailableError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { notifyCapability, notifyUsers } from "../../shared/notifications/notify.js";
import { resolveEligibleRecipients } from "../../shared/notifications/recipient-resolver.js";
import { storageService } from "../../shared/storage/storage-service.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { finalizedAttendance } from "../attendance/attendance.read-model.js";
import { getEmployee } from "../employees/employees.service.js";
import { rotationSetup } from "../rotation/rotation.read-model.js";
import { recordHistory } from "../workforce/business-history.repository.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { employeesInScope } from "../workforce/workforce.read-model.js";
import { thresholdsFor } from "../workforce-insights/staffing.read-model.js";
import config from "../../config/env.js";
import { approvedLeave } from "./leave.read-model.js";
import { typeVersions } from "./leave-config.service.js";
import { DATE, chargeableDays, parse, versionOn } from "./leave.policy.js";

// One explicit state machine for leave AND rotation requests
// (docs/v2/ENTITLEMENTS.md §7). Every transition is its own function: it
// locks the request row, checks the state it expects, and commits the state
// change, its conversation event, history, audit and notifications together.
// Entitlement is reserved only at approval, re-validated under the
// employee's ledger lock.

const OPEN = ["SUBMITTED", "INFO_REQUESTED"];
const HOLDING = ["APPROVED", "CANCELLATION_REQUESTED"];
const today = () => currentDateInAppTimezone();
const text = (max) => z.string().trim().max(max);
const optionalReason = z.object({ reason: text(1000).optional(), internalNote: text(2000).optional(), revision: z.number().int().min(1).optional() }).strict();
const HR_REVIEW = ["leave.review", "leave.review_department", "leave.approve"];

const DEPARTMENT = `LEFT JOIN LATERAL (SELECT ea.department_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= CURRENT_DATE
                    ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1) dep ON true`;

async function loadRequest(executor, id, { lock = false } = {}) {
  const { rows } = await executor.query(
    `SELECT r.*, e.user_id AS employee_user_id, e.primary_site_id, e.full_legal_name, e.employee_code, dep.department_id,
            lt.name AS leave_type_name
       FROM leave_requests r JOIN employees e ON e.id = r.employee_id ${DEPARTMENT}
       LEFT JOIN leave_types lt ON lt.id = r.leave_type_id
      WHERE r.id = $1 ${lock ? "FOR UPDATE OF r" : ""}`, [id]);
  return rows[0] ?? null;
}

// Where an HR reviewer may act: all sites, their site, or their department.
function hrScope(actor) {
  const siteId = employeeSiteFilter(actor);
  const fullReview = actor.permissions.has("leave.review") || actor.permissions.has("leave.approve");
  return { siteId, departmentId: fullReview ? null : actor.departmentId ?? "00000000-0000-0000-0000-000000000000" };
}

function inHrScope(actor, r) {
  if (!HR_REVIEW.some((p) => actor.permissions.has(p))) return false;
  const scope = hrScope(actor);
  return (scope.siteId === null || scope.siteId === r.primary_site_id) && (scope.departmentId === null || scope.departmentId === r.department_id);
}

const isOwner = (actor, r) => Boolean(actor.employeeId) && actor.employeeId === r.employee_id;
const isAssigned = (actor, r) => r.review_stage === "UM" && r.assigned_reviewer_user_id === actor.id && actor.permissions.has("leave.review_transferred");
const isViewer = (actor, r) => actor.permissions.has("leave.view") && (employeeSiteFilter(actor) === null || employeeSiteFilter(actor) === r.primary_site_id);
const seesInternal = (actor, r) => !isOwner(actor, r) && (inHrScope(actor, r) || isAssigned(actor, r));

// Only the reviewer of the current stage decides: HR (leave.approve) at the
// HR stage, the assigned Upper Management reviewer at the UM stage. Nobody
// decides their own request.
function assertDecider(actor, r) {
  if (isOwner(actor, r)) throw new ForbiddenError("You cannot decide your own leave request.");
  if (r.review_stage === "UM") {
    if (!isAssigned(actor, r)) throw new ForbiddenError("This request is with its assigned Upper Management reviewer.");
  } else if (!actor.permissions.has("leave.approve") || !inHrScope(actor, r)) throw new ForbiddenError();
}

function assertReviewer(actor, r) {
  if (isOwner(actor, r)) throw new ForbiddenError("You can't review your own request.");
  if (r.review_stage === "UM" ? !isAssigned(actor, r) : !inHrScope(actor, r)) throw new ForbiddenError();
}

function expectState(r, states, revision) {
  if (!r) throw new NotFoundError("Leave request not found.");
  if (!states.includes(r.status)) throw new ConflictError("This request has already been decided or changed. Reload to see its current state.");
  if (revision !== undefined && revision !== r.revision) throw new ConflictError("Someone else changed this request. Reload and try again.");
}

async function addMessage(client, requestId, { authorId = null, kind, visibility = "EMPLOYEE", eventType = null, body = null }) {
  const { rows: [m] } = await client.query(
    "INSERT INTO leave_request_messages (request_id, author_user_id, kind, visibility, event_type, body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [requestId, authorId, kind, visibility, eventType, body || null]);
  return m.id;
}

async function bump(client, id, sets, values = []) {
  const { rows: [row] } = await client.query(
    `UPDATE leave_requests SET ${sets}, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`, [id, ...values]);
  return row;
}

// Notification payloads carry dates and category only — never reasons,
// conversation text or attachments.
const payloadOf = (r, extra = {}) => ({ kind: r.kind, leaveType: r.leave_type_name ?? null, startDate: r.start_date, endDate: r.end_date, ...extra });

async function notifyReviewers(client, r, notice, capability = "leave.review") {
  const ids = (await resolveEligibleRecipients({ capabilityCode: capability, allScopePermissionCode: "workforce.all_sites", siteId: r.primary_site_id, executor: client }))
    .filter((id) => id !== r.employee_user_id);
  return notifyUsers(client, ids, { ...notice, siteId: r.primary_site_id, entityType: "LEAVE_REQUEST", entityId: r.id, payload: payloadOf(r) });
}

const notifyEmployee = (client, r, eventType, key, extra = {}) => notifyUsers(client, [r.employee_user_id], {
  eventType, entityType: "LEAVE_REQUEST", entityId: r.id, siteId: r.primary_site_id, key, payload: payloadOf(r, extra) });

async function moduleState(siteId, id) {
  return effectiveStates(await restrictedStateRows(), siteId)[id];
}

async function assertRotationUsable(siteId) {
  if ((await moduleState(siteId, "rotation")) !== "ENABLED") {
    throw new ModuleUnavailableError("Rotation requests are unavailable while the Rotation module is restricted.", { module: "rotation" });
  }
}

// ── Submission ──────────────────────────────────────────────────────────────

const submitSchema = z.object({
  kind: z.enum(["LEAVE", "ROTATION"]).default("LEAVE"),
  leaveTypeId: z.string().uuid().optional(),
  startDate: DATE,
  endDate: DATE,
  halfDay: z.boolean().default(false),
  requestedDays: z.number().positive().max(366).optional(),
  reason: text(1000).optional(),
  handoverNotes: text(1000).optional(),
  amendsRequestId: z.string().uuid().optional(),
}).strict();

// What a request would charge: chargeable days, metering and the rules used.
async function evaluate(employee, input, executor = pool) {
  if (input.kind === "ROTATION") {
    if (input.leaveTypeId) throw new ValidationError("A rotation request has no leave category.");
    await assertRotationUsable(employee.primary_site_id);
    if ((await rotationSetup(employee.id, executor)) !== "ACTIVE") {
      throw new ConflictError("Your rotation entitlement isn't set up yet. HR needs to assign your rotation policy and confirm your opening balance.");
    }
    const days = await chargeableDays({ kind: "ROTATION", startDate: input.startDate, endDate: input.endDate, halfDay: input.halfDay }, executor);
    return { days, metered: true, module: "ROTATION", version: null };
  }
  if (!input.leaveTypeId) throw new ValidationError("Choose a leave category.");
  const type = (await executor.query("SELECT id, name, is_active FROM leave_types WHERE id = $1", [input.leaveTypeId])).rows[0];
  if (!type?.is_active) throw new ValidationError("Invalid leave type.");
  const version = versionOn(await typeVersions(executor, type.id), input.startDate);
  if (!version) {
    // Rules not configured: the pre-V2 behaviour, unmetered whole days.
    if (input.halfDay) throw new ValidationError("Half days aren't allowed for this category.");
    const span = (Date.parse(`${input.endDate}T00:00:00Z`) - Date.parse(`${input.startDate}T00:00:00Z`)) / 86_400_000 + 1;
    if (span < 1) throw new ValidationError("End date must not be before start date.");
    if (input.requestedDays > span) throw new ValidationError("Requested days cannot exceed the date range.");
    const units = Math.round((input.requestedDays ?? span) * 100);
    return { days: null, units, metered: false, module: "LEAVE", version: null, type };
  }
  if (version.employment_type_ids) {
    const { rows: [et] } = await executor.query(
      `SELECT ea.employment_type_id FROM employment_assignments ea WHERE ea.employee_id = $1 AND ea.effective_date <= $2
        ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1`, [employee.id, input.startDate]);
    if (!version.employment_type_ids.includes(et?.employment_type_id)) throw new ValidationError("This leave category doesn't apply to your employment type.");
  }
  const days = await chargeableDays({ kind: "LEAVE", version, startDate: input.startDate, endDate: input.endDate, halfDay: input.halfDay, siteId: employee.primary_site_id }, executor);
  return { days, metered: version.metered, module: "LEAVE", version, type };
}

const unitsOf = (e) => e.units ?? e.days.reduce((s, d) => s + d.units, 0);

// Coverage today: would the current entitlement cover these days? Pending
// requests are shown as demand but never deducted.
async function coverage(executor, employeeId, e) {
  if (!e.metered) return { covered: true };
  const current = await lots(executor, { employeeId, module: e.module, leaveTypeId: e.module === "LEAVE" ? e.type.id : null });
  try {
    planAllocations(current, e.days);
    return { covered: true };
  } catch (error) {
    return { covered: false, message: error.message };
  }
}

async function selfEmployee(actor, employeeId) {
  const employee = await getEmployee(actor, employeeId);
  if (!isOwner(actor, { employee_id: employee.id })) throw new ForbiddenError("Leave can only be submitted by the employee themselves.");
  if (!actor.permissions.has("leave.self.create")) throw new ForbiddenError();
  return employee;
}

// Live form preview: duration, available entitlement, projected remainder.
export async function preview(actor, employeeId, body) {
  const input = parse(submitSchema, body);
  const employee = await selfEmployee(actor, employeeId);
  const e = await evaluate(employee, input);
  const units = unitsOf(e);
  const result = { durationDays: toDays(units), metered: e.metered, days: e.days?.map((d) => ({ date: d.date, days: toDays(d.units) })) ?? null,
    requiresReason: Boolean(e.version?.requires_reason), requiresDocument: Boolean(e.version?.requires_document), paid: e.version ? e.version.paid : null };
  if (e.metered) {
    const current = await lots(pool, { employeeId: employee.id, module: e.module, leaveTypeId: e.module === "LEAVE" ? e.type.id : null });
    const d = today();
    const available = current.filter((l) => !l.reversed_at && l.earned_on <= d && (l.expires_on === null || l.expires_on > d)).reduce((s, l) => s + l.remaining_units, 0);
    const cover = await coverage(pool, employee.id, e);
    Object.assign(result, { availableDays: toDays(available), projectedRemainingDays: toDays(available - units), covered: cover.covered, coverageMessage: cover.message ?? null });
  }
  return result;
}

export async function submit(actor, employeeId, body, files = []) {
  const input = parse(submitSchema, body);
  const employee = await selfEmployee(actor, employeeId);
  const e = await evaluate(employee, input);
  if (e.version?.requires_reason && !input.reason) throw new ValidationError("A reason is required for this leave category.");
  if (e.version?.requires_document && !files.length) throw new ValidationError("A supporting document is required for this leave category.");
  const cover = await coverage(pool, employee.id, e);
  if (!cover.covered) throw new ConflictError(`Insufficient balance. ${cover.message}`);
  if (input.amendsRequestId) {
    const original = await loadRequest(pool, input.amendsRequestId);
    if (!original || original.employee_id !== employee.id || original.status !== "APPROVED" || original.kind !== input.kind || original.start_date <= today()) {
      throw new ConflictError("Only your own approved request that hasn't started yet can be changed.");
    }
    const { rowCount } = await pool.query("SELECT 1 FROM leave_requests WHERE amends_request_id = $1 AND status IN ('SUBMITTED','INFO_REQUESTED')", [original.id]);
    if (rowCount) throw new ConflictError("A change to this request is already waiting for review.");
  }
  const units = unitsOf(e);
  const saved = [];
  try {
    for (const f of files) saved.push({ ...f, stored: await storageService.save(f.buffer, { gatePassId: employee.id, category: "leave-attachment", extension: f.extension, namespace: "workforce" }) });
    return await withTransaction(async (client) => {
      const { rows: [r] } = await client.query(
        `INSERT INTO leave_requests (employee_id, kind, leave_type_id, leave_type_version_id, start_date, end_date, half_day, requested_days,
            duration_units, metered, reason, handover_notes, amends_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING id, employee_id, kind, leave_type_id, start_date, end_date, requested_days, duration_units, reason, status, created_at`,
        [employee.id, input.kind, input.leaveTypeId ?? null, e.version?.id ?? null, input.startDate, input.endDate, input.halfDay, units / 100,
          units, e.metered, input.reason ?? null, input.handoverNotes ?? null, input.amendsRequestId ?? null]);
      await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: input.amendsRequestId ? "CHANGE_SUBMITTED" : "SUBMITTED" });
      for (const f of saved) await insertAttachment(client, r.id, actor.id, "EMPLOYEE", f);
      await recordHistory(client, { employeeId: employee.id, eventType: "LEAVE_SUBMITTED", actorUserId: actor.id,
        summary: { requestId: r.id, kind: input.kind, leaveTypeId: input.leaveTypeId ?? null, startDate: input.startDate, endDate: input.endDate } });
      const full = await loadRequest(client, r.id);
      await notifyReviewers(client, full, { eventType: input.kind === "ROTATION" ? "ROTATION_REQUEST_SUBMITTED" : "LEAVE_REQUEST_SUBMITTED", key: `leave-submitted:${r.id}` });
      return { ...r, requested_days: Number(r.requested_days), durationDays: toDays(units) };
    });
  } catch (error) {
    for (const f of saved) await storageService.remove(f.stored.storageKey).catch(() => {});
    throw error;
  }
}

// ── Employee actions ────────────────────────────────────────────────────────

export async function withdraw(actor, requestId) {
  if (!actor.employeeId) throw new NotFoundError("No Employee record is linked to your account.");
  if (!actor.permissions.has("leave.self.cancel")) throw new ForbiddenError();
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    if (!r || !isOwner(actor, r) || !OPEN.includes(r.status)) throw new ConflictError("Only your own SUBMITTED request can be cancelled.");
    const updated = await bump(client, r.id, "status = 'CANCELLED', cancelled_at = CURRENT_TIMESTAMP");
    await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: "WITHDRAWN" });
    await recordHistory(client, { employeeId: r.employee_id, eventType: "LEAVE_CANCELLED", summary: { requestId: r.id, withdrawn: true }, actorUserId: actor.id });
    return { id: updated.id, status: updated.status };
  });
}

export async function requestCancellation(actor, requestId, body) {
  const input = parse(z.object({ reason: text(1000).min(3) }).strict(), body);
  if (!actor.permissions.has("leave.self.request_cancellation")) throw new ForbiddenError();
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    if (!r || !isOwner(actor, r)) throw new NotFoundError("Leave request not found.");
    expectState(r, ["APPROVED"]);
    if (r.end_date < today()) throw new ConflictError("This absence has already ended.");
    await bump(client, r.id, "status = 'CANCELLATION_REQUESTED', cancellation_reason = $2, cancellation_requested_at = CURRENT_TIMESTAMP", [input.reason]);
    await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: "CANCELLATION_REQUESTED", body: input.reason });
    await recordHistory(client, { employeeId: r.employee_id, eventType: "LEAVE_CANCELLATION_REQUESTED", summary: { requestId: r.id }, actorUserId: actor.id });
    await notifyReviewers(client, r, { eventType: "LEAVE_CANCELLATION_REQUESTED", key: `leave-cancel-requested:${r.id}:${r.revision}` }, "leave.approve");
    return { id: r.id, status: "CANCELLATION_REQUESTED" };
  });
}

export async function respond(actor, requestId, body) {
  const input = parse(z.object({ message: text(4000).min(1) }).strict(), body);
  if (!actor.permissions.has("leave.self.respond")) throw new ForbiddenError();
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    if (!r || !isOwner(actor, r)) throw new NotFoundError("Leave request not found.");
    expectState(r, ["INFO_REQUESTED"]);
    await bump(client, r.id, "status = 'SUBMITTED'");
    await addMessage(client, r.id, { authorId: actor.id, kind: "RESPONSE", body: input.message });
    // The person who asked gets the reply (else the stage's reviewers).
    const asker = (await client.query(
      "SELECT author_user_id FROM leave_request_messages WHERE request_id = $1 AND kind = 'CLARIFICATION' ORDER BY created_at DESC LIMIT 1", [r.id])).rows[0]?.author_user_id;
    const key = `leave-responded:${r.id}:${r.revision}`;
    if (r.review_stage === "UM") await notifyUsers(client, [r.assigned_reviewer_user_id], { eventType: "LEAVE_EMPLOYEE_RESPONDED", entityType: "LEAVE_REQUEST", entityId: r.id, siteId: r.primary_site_id, key, payload: payloadOf(r) });
    else if (asker) await notifyUsers(client, [asker], { eventType: "LEAVE_EMPLOYEE_RESPONDED", entityType: "LEAVE_REQUEST", entityId: r.id, siteId: r.primary_site_id, key, payload: payloadOf(r) });
    else await notifyReviewers(client, r, { eventType: "LEAVE_EMPLOYEE_RESPONDED", key });
    return { id: r.id, status: "SUBMITTED" };
  });
}

// ── Reviewer actions ────────────────────────────────────────────────────────

export async function requestInfo(actor, requestId, body) {
  const input = parse(z.object({ question: text(4000).min(3), revision: z.number().int().min(1).optional() }).strict(), body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["SUBMITTED"], input.revision);
    assertReviewer(actor, r);
    await bump(client, r.id, "status = 'INFO_REQUESTED'");
    await addMessage(client, r.id, { authorId: actor.id, kind: "CLARIFICATION", body: input.question });
    await notifyEmployee(client, r, "LEAVE_INFO_REQUESTED", `leave-info:${r.id}:${r.revision}`);
    return { id: r.id, status: "INFO_REQUESTED" };
  });
}

export async function postMessage(actor, requestId, body) {
  const input = parse(z.object({ body: text(4000).min(1), internal: z.boolean().default(false) }).strict(), body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    if (!r) throw new NotFoundError("Leave request not found.");
    if (isOwner(actor, r)) {
      if (input.internal) throw new ForbiddenError();
      if (!actor.permissions.has("leave.self.view")) throw new ForbiddenError();
    } else if (!seesInternal(actor, r)) throw new ForbiddenError();
    const id = await addMessage(client, r.id, { authorId: actor.id, kind: input.internal ? "NOTE" : "MESSAGE", visibility: input.internal ? "INTERNAL" : "EMPLOYEE", body: input.body });
    if (!input.internal && !isOwner(actor, r)) await notifyEmployee(client, r, "LEAVE_MESSAGE", `leave-message:${id}`);
    return { id };
  });
}

export async function eligibleReviewers(actor, requestId, search = "") {
  const r = await loadRequest(pool, requestId);
  if (!r) throw new NotFoundError("Leave request not found.");
  if (!actor.permissions.has("leave.transfer") || !inHrScope(actor, r)) throw new ForbiddenError();
  const ids = (await resolveEligibleRecipients({ capabilityCode: "leave.review_transferred", allScopePermissionCode: "workforce.all_sites", siteId: r.primary_site_id }))
    .filter((id) => id !== r.employee_user_id && id !== actor.id);
  if (!ids.length) return [];
  const { rows } = await pool.query(
    `SELECT u.id, u.full_name, u.email, ro.name AS role FROM users u JOIN roles ro ON ro.id = u.role_id
      WHERE u.id = ANY($1) AND ($2 = '' OR u.full_name ILIKE '%' || $2 || '%' OR u.email ILIKE '%' || $2 || '%') ORDER BY u.full_name LIMIT 50`,
    [ids, String(search).slice(0, 100)]);
  return rows.map((u) => ({ id: u.id, name: u.full_name, email: u.email, role: u.role }));
}

// Eligible: active, holds leave.review_transferred (DENY applied), in scope
// for the employee's site, not the employee and not the transferring user.
export async function transfer(actor, requestId, body) {
  const input = parse(z.object({ reviewerUserId: z.string().uuid(), note: text(2000).optional(), revision: z.number().int().min(1).optional() }).strict(), body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["SUBMITTED"], input.revision);
    if (r.review_stage !== "HR") throw new ConflictError("This request is already with Upper Management.");
    if (isOwner(actor, r)) throw new ForbiddenError("You can't review your own request.");
    if (!actor.permissions.has("leave.transfer") || !inHrScope(actor, r)) throw new ForbiddenError();
    const eligible = await resolveEligibleRecipients({ capabilityCode: "leave.review_transferred", allScopePermissionCode: "workforce.all_sites", siteId: r.primary_site_id, executor: client });
    if (!eligible.includes(input.reviewerUserId) || input.reviewerUserId === r.employee_user_id || input.reviewerUserId === actor.id) {
      throw new ValidationError("Choose an active Upper Management reviewer who can decide requests for this employee's site.");
    }
    await bump(client, r.id, "review_stage = 'UM', assigned_reviewer_user_id = $2", [input.reviewerUserId]);
    await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: "TRANSFERRED" });
    if (input.note) await addMessage(client, r.id, { authorId: actor.id, kind: "NOTE", visibility: "INTERNAL", body: input.note });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: r.employee_id, action: "LEAVE_REQUEST_TRANSFERRED",
      metadata: { requestId: r.id, reviewerUserId: input.reviewerUserId } });
    await notifyUsers(client, [input.reviewerUserId], { eventType: "LEAVE_REQUEST_TRANSFERRED", entityType: "LEAVE_REQUEST", entityId: r.id,
      siteId: r.primary_site_id, key: `leave-transfer:${r.id}:${r.revision}`, payload: payloadOf(r) });
    return { id: r.id, reviewStage: "UM", assignedReviewerUserId: input.reviewerUserId };
  });
}

export async function returnToHr(actor, requestId, body) {
  const input = parse(z.object({ note: text(2000).optional(), revision: z.number().int().min(1).optional() }).strict(), body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["SUBMITTED", "INFO_REQUESTED"], input.revision);
    if (!isAssigned(actor, r)) throw new ForbiddenError("Only the assigned reviewer can return this request.");
    await bump(client, r.id, "review_stage = 'HR', assigned_reviewer_user_id = NULL");
    await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: "RETURNED" });
    if (input.note) await addMessage(client, r.id, { authorId: actor.id, kind: "NOTE", visibility: "INTERNAL", body: input.note });
    await notifyReviewers(client, r, { eventType: "LEAVE_REQUEST_RETURNED", key: `leave-returned:${r.id}:${r.revision}` });
    return { id: r.id, reviewStage: "HR" };
  });
}

async function overlapping(client, r) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM leave_requests WHERE employee_id = $1 AND id <> $2 AND id IS DISTINCT FROM $3::uuid AND status = ANY($4)
        AND start_date <= $6 AND end_date >= $5`,
    [r.employee_id, r.id, r.amends_request_id, HOLDING, r.start_date, r.end_date]);
  return rowCount > 0;
}

export async function approve(actor, requestId, body) {
  const input = parse(optionalReason, body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["SUBMITTED"], input.revision);
    assertDecider(actor, r);
    if (r.kind === "ROTATION") await assertRotationUsable(r.primary_site_id);
    const module = r.kind === "ROTATION" ? "ROTATION" : "LEAVE";
    await lockLedger(client, r.employee_id, module);
    if (await overlapping(client, r)) throw new ConflictError("The employee already has approved absence overlapping these dates.");
    if (r.amends_request_id) {
      const original = await loadRequest(client, r.amends_request_id, { lock: true });
      if (original.status !== "APPROVED") throw new ConflictError("The request being changed is no longer approved.");
      // Once the original has started, its past days are used and can't be
      // re-charged by the change: cancel it instead and request again.
      if (original.start_date <= today()) throw new ConflictError("The original absence has already started, so it can't be replaced by a change. Ask for a cancellation and submit a new request.");
      await releaseRequest(client, { requestId: original.id, fromDate: today(), actorId: actor.id });
      await bump(client, original.id, "status = 'CANCELLED', cancelled_at = CURRENT_TIMESTAMP");
      await addMessage(client, original.id, { authorId: actor.id, kind: "EVENT", eventType: "REPLACED_BY_CHANGE" });
    }
    if (r.metered) {
      const version = r.leave_type_version_id ? (await client.query("SELECT * FROM leave_type_versions WHERE id = $1", [r.leave_type_version_id])).rows[0] : null;
      const days = await chargeableDays({ kind: r.kind, version, startDate: r.start_date, endDate: r.end_date, halfDay: r.half_day, siteId: r.primary_site_id }, client);
      await allocate(client, { employeeId: r.employee_id, module, leaveTypeId: module === "LEAVE" ? r.leave_type_id : null, days, requestId: r.id, actorId: actor.id, today: today() });
      const units = days.reduce((s, d) => s + d.units, 0);
      if (units !== r.duration_units) await client.query("UPDATE leave_requests SET duration_units = $2, requested_days = $3 WHERE id = $1", [r.id, units, units / 100]);
    }
    const updated = await bump(client, r.id, "status = 'APPROVED', decided_by_user_id = $2, decided_at = CURRENT_TIMESTAMP, decision_remark = $3",
      [actor.id, input.reason || null]);
    await finishDecision(client, actor, r, "APPROVED", input);
    return { id: updated.id, status: updated.status };
  });
}

export async function reject(actor, requestId, body) {
  const input = parse(optionalReason, body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["SUBMITTED"], input.revision);
    assertDecider(actor, r);
    const updated = await bump(client, r.id, "status = 'REJECTED', decided_by_user_id = $2, decided_at = CURRENT_TIMESTAMP, decision_remark = $3",
      [actor.id, input.reason || null]);
    await finishDecision(client, actor, r, "REJECTED", input);
    return { id: updated.id, status: updated.status };
  });
}

async function finishDecision(client, actor, r, status, input) {
  await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: status, body: input.reason });
  if (input.internalNote) await addMessage(client, r.id, { authorId: actor.id, kind: "NOTE", visibility: "INTERNAL", body: input.internalNote });
  await recordHistory(client, { employeeId: r.employee_id, eventType: status === "APPROVED" ? "LEAVE_APPROVED" : "LEAVE_REJECTED",
    summary: { requestId: r.id, kind: r.kind, remark: input.reason || null }, actorUserId: actor.id });
  await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: r.employee_id, action: "LEAVE_REQUEST_DECIDED",
    metadata: { requestId: r.id, kind: r.kind, status, stage: r.review_stage } });
  await notifyEmployee(client, r, status === "APPROVED" ? "LEAVE_APPROVED" : "LEAVE_REJECTED", `leave-decided:${r.id}`, { status });
}

export async function decideCancellation(actor, requestId, body) {
  const input = parse(z.object({ approve: z.boolean(), reason: text(1000).optional(), revision: z.number().int().min(1).optional() }).strict(), body);
  return withTransaction(async (client) => {
    const r = await loadRequest(client, requestId, { lock: true });
    expectState(r, ["CANCELLATION_REQUESTED"], input.revision);
    if (isOwner(actor, r)) throw new ForbiddenError("You cannot decide your own leave request.");
    if (!actor.permissions.has("leave.approve") || !inHrScope(actor, r)) throw new ForbiddenError();
    let released = 0;
    if (input.approve) {
      await lockLedger(client, r.employee_id, r.kind === "ROTATION" ? "ROTATION" : "LEAVE");
      // Days already taken stay used; today and later are given back.
      released = await releaseRequest(client, { requestId: r.id, fromDate: today(), actorId: actor.id });
      await bump(client, r.id, "status = 'CANCELLED', cancelled_at = CURRENT_TIMESTAMP");
    } else await bump(client, r.id, "status = 'APPROVED'");
    const outcome = input.approve ? "CANCELLATION_APPROVED" : "CANCELLATION_REJECTED";
    await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: outcome, body: input.reason });
    await recordHistory(client, { employeeId: r.employee_id, eventType: input.approve ? "LEAVE_CANCELLED" : "LEAVE_CANCELLATION_REJECTED",
      summary: { requestId: r.id, releasedDays: toDays(released) }, actorUserId: actor.id });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: r.employee_id, action: "LEAVE_REQUEST_DECIDED", metadata: { requestId: r.id, status: outcome } });
    await notifyEmployee(client, r, "LEAVE_CANCELLATION_DECIDED", `leave-cancel-decided:${r.id}:${r.revision}`, { status: outcome });
    return { id: r.id, status: input.approve ? "CANCELLED" : "APPROVED", releasedDays: toDays(released) };
  });
}

// Legacy endpoint: POST /leave/:id/decide { status, remark }.
export const decideLegacy = (actor, requestId, body) => {
  const input = parse(z.object({ status: z.enum(["APPROVED", "REJECTED"]), remark: text(500).optional() }).strict(), body);
  return (input.status === "APPROVED" ? approve : reject)(actor, requestId, { reason: input.remark });
};

// ── Attachments ─────────────────────────────────────────────────────────────

async function insertAttachment(client, requestId, actorId, visibility, f) {
  await client.query(
    `INSERT INTO leave_request_attachments (request_id, uploaded_by_user_id, visibility, storage_key, mime_type, size_bytes, checksum_sha256, original_filename)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [requestId, actorId, visibility, f.stored.storageKey, f.mimeType, f.stored.sizeBytes, f.stored.checksumSha256, f.originalFilename]);
}

export async function addAttachment(actor, requestId, file, { internal = false } = {}) {
  const r = await loadRequest(pool, requestId);
  if (!r) throw new NotFoundError("Leave request not found.");
  if (isOwner(actor, r)) {
    if (internal || !actor.permissions.has("leave.self.view")) throw new ForbiddenError();
    if (![...OPEN, "APPROVED", "CANCELLATION_REQUESTED"].includes(r.status)) throw new ConflictError("This request is closed.");
  } else if (!seesInternal(actor, r)) throw new ForbiddenError();
  const stored = await storageService.save(file.buffer, { gatePassId: r.employee_id, category: "leave-attachment", extension: file.extension, namespace: "workforce" });
  try {
    return await withTransaction(async (client) => {
      await insertAttachment(client, r.id, actor.id, internal ? "INTERNAL" : "EMPLOYEE", { ...file, stored });
      await addMessage(client, r.id, { authorId: actor.id, kind: "EVENT", eventType: "ATTACHMENT_ADDED", visibility: internal ? "INTERNAL" : "EMPLOYEE" });
      return { added: true };
    });
  } catch (error) {
    await storageService.remove(stored.storageKey).catch(() => {});
    throw error;
  }
}

export async function downloadAttachment(actor, requestId, attachmentId) {
  const r = await loadRequest(pool, requestId);
  if (!r || !canView(actor, r)) throw new NotFoundError("Attachment not found.");
  const a = (await pool.query("SELECT * FROM leave_request_attachments WHERE id = $1 AND request_id = $2", [attachmentId, requestId])).rows[0];
  // INTERNAL documents never reach the employee — not even by guessing the URL.
  if (!a || (a.visibility === "INTERNAL" && !seesInternal(actor, r))) throw new NotFoundError("Attachment not found.");
  const buffer = await storageService.read(a.storage_key);
  if (!storageService.verifyChecksum(buffer, a.checksum_sha256)) throw new ConflictError("The stored file failed its integrity check.");
  return { buffer, mimeType: a.mime_type, filename: a.original_filename || `attachment.${a.mime_type.split("/")[1]}` };
}

// ── Reading ─────────────────────────────────────────────────────────────────

function canView(actor, r) {
  if (isOwner(actor, r)) return actor.permissions.has("leave.self.view");
  return inHrScope(actor, r) || isAssigned(actor, r) || isViewer(actor, r);
}

const LIST_COLUMNS = `r.id, r.kind, r.leave_type_id, lt.name AS leave_type_name, r.start_date, r.end_date, r.half_day, r.requested_days,
  r.duration_units, r.metered, r.reason, r.status, r.review_stage, r.decided_by_user_id, r.decided_at, r.decision_remark, r.created_at,
  r.cancellation_requested_at, r.cancelled_at, r.amends_request_id, r.revision`;

const listRow = (r) => ({ ...r, requested_days: Number(r.requested_days), durationDays: toDays(r.duration_units) });

export async function listForEmployee(actor, employeeId) {
  const employee = await getEmployee(actor, employeeId);
  if (isOwner(actor, { employee_id: employee.id })) {
    if (!actor.permissions.has("leave.self.view")) throw new ForbiddenError();
  } else if (![...HR_REVIEW, "leave.view", "leave.manage"].some((p) => actor.permissions.has(p))) throw new ForbiddenError();
  else if (employeeSiteFilter(actor) && employeeSiteFilter(actor) !== employee.primary_site_id) throw new NotFoundError("Employee not found.");
  const { rows } = await pool.query(
    `SELECT ${LIST_COLUMNS},
            (SELECT body FROM leave_request_messages m WHERE m.request_id = r.id AND m.kind = 'CLARIFICATION' ORDER BY m.created_at DESC LIMIT 1) AS latest_question
       FROM leave_requests r LEFT JOIN leave_types lt ON lt.id = r.leave_type_id
      WHERE r.employee_id = $1 ORDER BY r.start_date DESC, r.created_at DESC`, [employee.id]);
  return rows.map((r) => ({ ...listRow(r), latest_question: r.status === "INFO_REQUESTED" ? r.latest_question : null }));
}

export async function detail(actor, requestId) {
  const r = await loadRequest(pool, requestId);
  if (!r || !canView(actor, r)) throw new NotFoundError("Leave request not found.");
  const internal = seesInternal(actor, r);
  const { rows: messages } = await pool.query(
    `SELECT m.id, m.kind, m.visibility, m.event_type, m.body, m.created_at, u.full_name AS author_name, m.author_user_id = $2 AS mine,
            (e.user_id IS NOT NULL AND m.author_user_id = e.user_id) AS from_employee
       FROM leave_request_messages m LEFT JOIN users u ON u.id = m.author_user_id
       JOIN leave_requests lr ON lr.id = m.request_id JOIN employees e ON e.id = lr.employee_id
      WHERE m.request_id = $1 AND ($3 OR m.visibility = 'EMPLOYEE') ORDER BY m.created_at, m.id`, [r.id, actor.id, internal]);
  const { rows: attachments } = await pool.query(
    `SELECT id, visibility, mime_type, size_bytes, original_filename, created_at FROM leave_request_attachments
      WHERE request_id = $1 AND ($2 OR visibility = 'EMPLOYEE') ORDER BY created_at`, [r.id, internal]);
  const out = {
    id: r.id, kind: r.kind, leaveTypeId: r.leave_type_id, leaveTypeName: r.leave_type_name, startDate: r.start_date, endDate: r.end_date,
    halfDay: r.half_day, durationDays: toDays(r.duration_units), metered: r.metered, reason: r.reason, handoverNotes: r.handover_notes,
    status: r.status, reviewStage: r.review_stage, decidedAt: r.decided_at, decisionReason: r.decision_remark, createdAt: r.created_at,
    cancellationReason: r.cancellation_reason, amendsRequestId: r.amends_request_id, revision: r.revision,
    messages: messages.map((m) => ({ id: m.id, kind: m.kind, internal: m.visibility === "INTERNAL", eventType: m.event_type, body: m.body,
      createdAt: m.created_at, authorName: m.author_name, mine: m.mine, fromEmployee: m.from_employee })),
    attachments: attachments.map((a) => ({ id: a.id, internal: a.visibility === "INTERNAL", mimeType: a.mime_type, sizeBytes: a.size_bytes, filename: a.original_filename, createdAt: a.created_at })),
    can: {
      withdraw: isOwner(actor, r) && OPEN.includes(r.status) && actor.permissions.has("leave.self.cancel"),
      respond: isOwner(actor, r) && r.status === "INFO_REQUESTED" && actor.permissions.has("leave.self.respond"),
      requestCancellation: isOwner(actor, r) && r.status === "APPROVED" && r.end_date >= today() && actor.permissions.has("leave.self.request_cancellation"),
      change: isOwner(actor, r) && r.status === "APPROVED" && r.start_date > today() && actor.permissions.has("leave.self.create"),
      decide: !isOwner(actor, r) && r.status === "SUBMITTED" && (r.review_stage === "UM" ? isAssigned(actor, r) : actor.permissions.has("leave.approve") && inHrScope(actor, r)),
      requestInfo: !isOwner(actor, r) && r.status === "SUBMITTED" && (r.review_stage === "UM" ? isAssigned(actor, r) : inHrScope(actor, r)),
      transfer: !isOwner(actor, r) && r.status === "SUBMITTED" && r.review_stage === "HR" && actor.permissions.has("leave.transfer") && inHrScope(actor, r),
      returnToHr: OPEN.includes(r.status) && isAssigned(actor, r),
      decideCancellation: !isOwner(actor, r) && r.status === "CANCELLATION_REQUESTED" && actor.permissions.has("leave.approve") && inHrScope(actor, r),
      message: isOwner(actor, r) || internal,
      note: internal,
    },
  };
  if (isOwner(actor, r) && !internal) return out;
  // Staff view: employee, reviewer, entitlement, overlaps, attendance.
  const reviewer = r.assigned_reviewer_user_id ? (await pool.query("SELECT full_name FROM users WHERE id = $1", [r.assigned_reviewer_user_id])).rows[0]?.full_name : null;
  const { rows: overlaps } = await pool.query(
    `SELECT r2.id, r2.kind, lt.name AS leave_type_name, r2.start_date, r2.end_date, r2.status, e.full_legal_name, e.employee_code, r2.employee_id = $1 AS same_employee
       FROM leave_requests r2 JOIN employees e ON e.id = r2.employee_id ${DEPARTMENT} LEFT JOIN leave_types lt ON lt.id = r2.leave_type_id
      WHERE r2.id <> $2 AND r2.status IN ('SUBMITTED','INFO_REQUESTED','APPROVED','CANCELLATION_REQUESTED') AND r2.start_date <= $4 AND r2.end_date >= $3
        AND (r2.employee_id = $1 OR (dep.department_id IS NOT DISTINCT FROM $5::uuid AND e.primary_site_id = $6))
      ORDER BY r2.start_date LIMIT 20`,
    [r.employee_id, r.id, r.start_date, r.end_date, r.department_id, r.primary_site_id]);
  const module = r.kind === "ROTATION" ? "ROTATION" : "LEAVE";
  const entitlement = r.metered ? await balance(pool, { employeeId: r.employee_id, module, leaveTypeId: module === "LEAVE" ? r.leave_type_id : null, today: today() }) : null;
  const attendanceAvailable = !["DISABLED", "MAINTENANCE"].includes(await moduleState(r.primary_site_id, "attendance"));
  const from = r.start_date < today() ? r.start_date : null;
  const facts = attendanceAvailable && from ? await finalizedAttendance(r.employee_id, from, r.end_date < today() ? r.end_date : today()) : [];
  return {
    ...out,
    staffing: ["SUBMITTED", "INFO_REQUESTED"].includes(r.status) ? await staffingWarnings(r) : [],
    employee: { id: r.employee_id, code: r.employee_code, name: r.full_legal_name },
    assignedReviewer: reviewer ? { id: r.assigned_reviewer_user_id, name: reviewer } : null,
    entitlement: entitlement && { availableDays: toDays(entitlement.available), reservedDays: toDays(entitlement.reserved), usedDays: toDays(entitlement.used),
      expiredDays: toDays(entitlement.expired), nextExpiry: entitlement.nextExpiry && { date: entitlement.nextExpiry.date, days: toDays(entitlement.nextExpiry.units) } },
    overlaps: overlaps.map((o) => ({ id: o.id, kind: o.kind, leaveTypeName: o.leave_type_name, startDate: o.start_date, endDate: o.end_date, status: o.status,
      employeeName: o.full_legal_name, employeeCode: o.employee_code, sameEmployee: o.same_employee })),
    attendance: attendanceAvailable ? facts.map((f) => ({ date: f.attendance_date, category: f.category })) : null,
  };
}

const queueSchema = z.object({
  status: z.enum(["SUBMITTED", "INFO_REQUESTED", "APPROVED", "REJECTED", "CANCELLATION_REQUESTED", "CANCELLED", "OPEN", "ALL"]).default("OPEN"),
  kind: z.enum(["LEAVE", "ROTATION"]).optional(),
  stage: z.enum(["HR", "UM", "MINE"]).optional(),
  siteId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
  reviewerUserId: z.string().uuid().optional(),
  from: DATE.optional(),
  to: DATE.optional(),
}).strict();

// HR sees their scope (both stages, for oversight); a UM reviewer sees what
// is assigned to them.
export async function queue(actor, query) {
  const input = parse(queueSchema, query, "Invalid filters.");
  const hr = HR_REVIEW.some((p) => actor.permissions.has(p));
  const um = actor.permissions.has("leave.review_transferred");
  if (!hr && !um) throw new ForbiddenError();
  const scope = hr ? hrScope(actor) : { siteId: employeeSiteFilter(actor), departmentId: null };
  if (scope.siteId && input.siteId && input.siteId !== scope.siteId) throw new ForbiddenError("Requests are limited to your assigned site.");
  const statuses = input.status === "OPEN" ? [...OPEN, "CANCELLATION_REQUESTED"] : input.status === "ALL" ? null : [input.status];
  const onlyMine = !hr || input.stage === "MINE";
  const { rows } = await pool.query(
    `SELECT ${LIST_COLUMNS}, e.id AS employee_id, e.employee_code, e.full_legal_name, s.name AS site_name, d.name AS department_name,
            r.assigned_reviewer_user_id, ru.full_name AS assigned_reviewer_name,
            EXISTS (SELECT 1 FROM leave_request_attachments a WHERE a.request_id = r.id) AS has_attachments
       FROM leave_requests r JOIN employees e ON e.id = r.employee_id ${DEPARTMENT}
       LEFT JOIN departments d ON d.id = dep.department_id LEFT JOIN sites s ON s.id = e.primary_site_id
       LEFT JOIN leave_types lt ON lt.id = r.leave_type_id LEFT JOIN users ru ON ru.id = r.assigned_reviewer_user_id
      WHERE ($1::text[] IS NULL OR r.status = ANY($1)) AND ($2::text IS NULL OR r.kind = $2)
        AND ($3::uuid IS NULL OR e.primary_site_id = $3) AND ($4::uuid IS NULL OR dep.department_id = $4)
        AND ($5::uuid IS NULL OR r.employee_id = $5) AND ($6::uuid IS NULL OR r.assigned_reviewer_user_id = $6)
        AND ($7::date IS NULL OR r.end_date >= $7) AND ($8::date IS NULL OR r.start_date <= $8)
        AND ($9::text IS NULL OR r.review_stage = $9) AND (NOT $10 OR r.assigned_reviewer_user_id = $11)
      ORDER BY CASE WHEN r.status IN ('SUBMITTED','CANCELLATION_REQUESTED') THEN 0 ELSE 1 END, r.created_at
      LIMIT 500`,
    [statuses, input.kind ?? null, scope.siteId ?? input.siteId ?? null, scope.departmentId ?? input.departmentId ?? null, input.employeeId ?? null,
      input.reviewerUserId ?? null, input.from ?? null, input.to ?? null, input.stage === "HR" || input.stage === "UM" ? input.stage : null, onlyMine, actor.id]);
  return rows.map((r) => ({ ...listRow(r), employee_id: r.employee_id, employee_code: r.employee_code, full_legal_name: r.full_legal_name,
    site_name: r.site_name, department_name: r.department_name, assigned_reviewer_user_id: r.assigned_reviewer_user_id,
    assigned_reviewer_name: r.assigned_reviewer_name, has_attachments: r.has_attachments, own: r.employee_id === actor.employeeId }));
}

// Legacy: GET /leave/pending — HR-stage requests awaiting a decision.
export const pendingLegacy = (actor) => {
  if (!actor.permissions.has("leave.approve")) throw new ForbiddenError();
  return queue(actor, { status: "SUBMITTED", stage: "HR" });
};

// Advisory staffing check for a pending request (P-09): would approving it
// leave the employee's department (or site) below its configured minimum on
// any day? Uses Workforce placement, approved absence and Workforce
// Insights' thresholds when that module is available. Never blocks.
async function staffingWarnings(r) {
  if (UNAVAILABLE_STATES.has(await moduleState(r.primary_site_id, "workforce_insights"))) return [];
  const thresholds = await thresholdsFor(r.primary_site_id);
  if (!thresholds.length) return [];
  const end = r.end_date < addDaysIso(r.start_date, 61) ? r.end_date : addDaysIso(r.start_date, 61);
  const staff = await employeesInScope({ siteId: r.primary_site_id, date: r.start_date }, config.appTimezone);
  const away = await approvedLeave(staff.map((e) => e.employee_id).filter((id) => id !== r.employee_id), r.start_date, end);
  const deptOf = new Map(staff.map((e) => [e.employee_id, e.department_id]));
  const warnings = [];
  for (const t of thresholds) {
    if (t.department_id && t.department_id !== r.department_id) continue;
    const members = staff.filter((e) => !t.department_id || e.department_id === t.department_id);
    for (let d = r.start_date; d <= end; d = addDaysIso(d, 1)) {
      const awayThatDay = away.filter((a) => a.start_date <= d && a.end_date >= d && (!t.department_id || deptOf.get(a.employee_id) === t.department_id)).length;
      const available = members.length - awayThatDay - (members.some((m) => m.employee_id === r.employee_id) ? 1 : 0);
      if (available < t.min_available) warnings.push({ date: d, scope: t.department_id ? "department" : "site", available, minimum: t.min_available });
    }
  }
  return warnings;
}
const UNAVAILABLE_STATES = new Set(["DISABLED", "MAINTENANCE"]);
function addDaysIso(date, n) {
  const x = new Date(`${date}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
