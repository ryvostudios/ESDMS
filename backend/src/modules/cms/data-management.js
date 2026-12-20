// V2.1 Phase E: Data Management Center, retention policies and legal holds.
// The database decides what may be deleted (dset_operation_plan/execute,
// migration 1787462000000); this module previews, orchestrates and finishes
// the Storage clean-up after the database commit (resumable per file).
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { storageService } from "../../shared/storage/storage-service.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";

const RECORD_TYPES = ["EMPLOYEE_DOCUMENT", "EMPLOYEE_CONTRACT", "EMPLOYEE_RECORD", "ATTENDANCE", "LEAVE", "GATE_PASS", "PROCUREMENT", "GOVERNANCE_AUDIT"];
const MODULES = ["gate_pass", "fleet", "procurement", "catalog", "attendance", "leave_rotation", "activity"];
// Typed confirmation the person must enter to execute (server-checked).
export const CONFIRMATION = {
  PURGE_RECORDS: "DELETE PERMANENTLY", DOCUMENT_CLEANUP: "DELETE PERMANENTLY", ACCOUNT_CLEANUP: "REMOVE ACCOUNTS",
  MODULE_RESET: "RESET MODULE", BUSINESS_RESET: "RESET BUSINESS DATA", FULL_RESET: "RESET ALL OPERATIONAL DATA",
  RETENTION_PURGE: "DELETE PERMANENTLY",
};

const reason = z.string().trim().min(5).max(500);
const policySchema = z.object({ recordType: z.enum(RECORD_TYPES), retentionMonths: z.number().int().min(1).max(1200), basis: reason }).strict();
const policyUpdateSchema = z.object({ retentionMonths: z.number().int().min(1).max(1200).optional(), basis: reason.optional(), isActive: z.boolean().optional(), revision: z.number().int().positive() }).strict();
const holdSchema = z.discriminatedUnion("scopeType", [
  z.object({ scopeType: z.literal("EMPLOYEE"), employeeId: z.string().uuid(), reason }).strict(),
  z.object({ scopeType: z.literal("RECORD_TYPE"), recordType: z.enum(RECORD_TYPES), reason }).strict(),
]);
const previewSchema = z.object({
  kind: z.enum(Object.keys(CONFIRMATION)),
  scope: z.object({
    module: z.enum(MODULES).optional(),
    documentIds: z.array(z.string().uuid()).max(500).optional(),
    userIds: z.array(z.string().uuid()).max(200).optional(),
    recordType: z.enum(RECORD_TYPES).optional(),
  }).strict().default({}),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
}).strict();
const executeSchema = z.object({ confirmation: z.string().trim() }).strict();

function parse(schema, body) {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new ValidationError("Invalid request.", parsed.error.flatten());
  return parsed.data;
}
// Database refusals become ordinary, explained responses.
function translate(error) {
  if (error?.code === "55P03") throw new ConflictError("Records in scope are being changed right now. Try again in a moment.");
  if (error?.code === "40001") throw new ConflictError("The data changed since the preview. Preview again.");
  if (error?.code === "55000") throw new ConflictError(error.message.replace(/^blocked: /, ""));
  if (error?.code === "42501") throw new ForbiddenError(error.message);
  if (error?.code === "22023") throw new ValidationError(error.message);
  throw error;
}

// --- retention and legal holds ----------------------------------------------
export async function listRetention() {
  const [policies, holds] = await Promise.all([
    pool.query("SELECT * FROM retention_policies ORDER BY record_type"),
    pool.query("SELECT * FROM legal_holds ORDER BY released_at IS NOT NULL, placed_at DESC LIMIT 200"),
  ]);
  return { recordTypes: RECORD_TYPES, policies: policies.rows, holds: holds.rows };
}
async function createPolicy(actor, input) {
  return withTransaction(async (client) => {
    const row = (await client.query(
      "INSERT INTO retention_policies (record_type, retention_months, basis, approved_by_user_id, approved_by_name) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [input.recordType, input.retentionMonths, input.basis, actor.id, actor.fullName])).rows[0];
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "RETENTION_POLICY_CHANGED", metadata: { operation: "create", recordType: row.record_type, retentionMonths: row.retention_months, basis: row.basis } });
    return row;
  }).catch((error) => { if (error?.code === "23505") throw new ConflictError("A policy for this record type already exists; edit it instead."); throw error; });
}
async function updatePolicy(actor, id, input) {
  return withTransaction(async (client) => {
    const current = (await client.query("SELECT * FROM retention_policies WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!current) throw new NotFoundError("Retention policy not found.");
    if (current.revision !== input.revision) throw new ConflictError("This policy changed since you opened it. Reload and try again.");
    const row = (await client.query(
      `UPDATE retention_policies SET retention_months = $2, basis = $3, is_active = $4, approved_by_user_id = $5, approved_by_name = $6,
              revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, input.retentionMonths ?? current.retention_months, input.basis ?? current.basis, input.isActive ?? current.is_active, actor.id, actor.fullName])).rows[0];
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "RETENTION_POLICY_CHANGED", metadata: {
      operation: "update", recordType: row.record_type, before: { retentionMonths: current.retention_months, isActive: current.is_active }, after: { retentionMonths: row.retention_months, isActive: row.is_active }, basis: row.basis } });
    return row;
  });
}
async function placeHold(actor, input) {
  return withTransaction(async (client) => {
    let label = null;
    if (input.scopeType === "EMPLOYEE") {
      const e = (await client.query("SELECT employee_code, full_legal_name FROM employees WHERE id = $1", [input.employeeId])).rows[0];
      if (!e) throw new NotFoundError("Employee not found.");
      label = `${e.full_legal_name} (${e.employee_code})`;
    }
    const row = (await client.query(
      `INSERT INTO legal_holds (scope_type, employee_id, employee_label, record_type, reason, placed_by_user_id, placed_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [input.scopeType, input.employeeId ?? null, label, input.recordType ?? null, input.reason, actor.id, actor.fullName])).rows[0];
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "LEGAL_HOLD_PLACED", targetEmployeeId: input.employeeId ?? null, metadata: { holdId: row.id, scopeType: row.scope_type, recordType: row.record_type, reason: row.reason } });
    return row;
  });
}
async function releaseHold(actor, id, releaseReason) {
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE legal_holds SET released_at = now(), released_by_user_id = $2, released_by_name = $3, release_reason = $4
        WHERE id = $1 AND released_at IS NULL RETURNING *`, [id, actor.id, actor.fullName, releaseReason])).rows[0];
    if (!row) throw new ConflictError("This hold is not active.");
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "LEGAL_HOLD_RELEASED", metadata: { holdId: id, reason: releaseReason } });
    return row;
  });
}

// --- data operations -----------------------------------------------------------
function assertMayRequest(actor, kind) {
  if (kind === "FULL_RESET" && actor.role !== "CEO") throw new ForbiddenError("A full operational reset is CEO-only.");
}

export async function previewOperation(actor, input) {
  assertMayRequest(actor, input.kind);
  const key = input.idempotencyKey ?? randomUUID();
  const existing = (await pool.query("SELECT * FROM data_operations WHERE idempotency_key = $1", [key])).rows[0];
  if (existing) {
    if (existing.requested_by_user_id !== actor.id) throw new ConflictError("This request key belongs to another operation.");
    return existing;
  }
  if (input.kind === "RETENTION_PURGE" && !input.scope.recordType) throw new ValidationError("Choose the record type to purge.");
  // The database binds the operation to the person who previewed it.
  input.scope = { ...input.scope, requester: actor.id };
  const plan = await pool.query("SELECT dset_operation_plan($1, $2::jsonb) AS plan", [input.kind, input.scope]).then((r) => r.rows[0].plan).catch(translate);
  const hash = (await pool.query("SELECT dset_plan_hash($1::jsonb) AS h", [plan])).rows[0].h;
  return withTransaction(async (client) => {
    const row = (await client.query(
      `INSERT INTO data_operations (kind, scope, plan, plan_hash, idempotency_key, requested_by_user_id, requested_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [input.kind, input.scope, plan, hash, key, actor.id, actor.fullName])).rows[0];
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "DATA_OPERATION_PREVIEWED", metadata: {
      operationId: row.id, kind: row.kind, scope: row.scope, files: plan.files, blockers: plan.blockers.length,
      rows: plan.tables.reduce((sum, t) => sum + Number(t.rows), 0) } });
    return row;
  });
}

// Deletes the operation's files; safe to repeat (a missing file is fine).
export async function finishStorage(operationId, limit = 200) {
  for (;;) {
    const { rows } = await pool.query(
      "SELECT id, storage_key FROM data_operation_items WHERE operation_id = $1 AND status IN ('PENDING','FAILED') AND attempts < 5 ORDER BY id LIMIT $2",
      [operationId, limit]);
    if (!rows.length) break;
    for (const item of rows) {
      try {
        const outcome = await storageService.removeVerified(item.storage_key);
        await pool.query("UPDATE data_operation_items SET status = $2, attempts = attempts + 1, last_error = NULL, updated_at = now() WHERE id = $1", [item.id, outcome]);
      } catch (error) {
        await pool.query("UPDATE data_operation_items SET status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = now() WHERE id = $1",
          [item.id, String(error.message).slice(0, 500)]);
      }
    }
    if (rows.length < limit) break;
  }
  const { rows: [left] } = await pool.query(
    "SELECT count(*) FILTER (WHERE status IN ('PENDING','FAILED'))::int AS remaining FROM data_operation_items WHERE operation_id = $1", [operationId]);
  if (left.remaining === 0) {
    await pool.query("UPDATE data_operations SET status = 'COMPLETED', completed_at = now() WHERE id = $1 AND status = 'DB_COMMITTED'", [operationId]);
  }
  return left.remaining;
}

export async function executeOperation(actor, id, input) {
  const op = (await pool.query("SELECT * FROM data_operations WHERE id = $1", [id])).rows[0];
  if (!op) throw new NotFoundError("Operation not found.");
  assertMayRequest(actor, op.kind);
  if (op.requested_by_user_id !== actor.id) throw new ForbiddenError("Only the person who previewed this operation can run it.");
  if (input.confirmation !== CONFIRMATION[op.kind]) throw new ValidationError(`Type "${CONFIRMATION[op.kind]}" to confirm.`);
  const result = await pool.query("SELECT dset_operation_execute($1) AS r", [id]).then((r) => r.rows[0].r).catch(translate);
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "DATA_OPERATION_EXECUTED", metadata: { operationId: id, kind: op.kind, scope: op.scope, ...result } });
  const remaining = await finishStorage(id);
  if (remaining === 0) await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "DATA_OPERATION_COMPLETED", metadata: { operationId: id, kind: op.kind } });
  return getOperation(id);
}

export async function resumeOperation(actor, id) {
  const op = (await pool.query("SELECT status FROM data_operations WHERE id = $1", [id])).rows[0];
  if (!op) throw new NotFoundError("Operation not found.");
  if (op.status !== "DB_COMMITTED") throw new ConflictError("Only an operation waiting for file clean-up can be resumed.");
  await pool.query("UPDATE data_operation_items SET attempts = 0 WHERE operation_id = $1 AND status = 'FAILED'", [id]);
  const remaining = await finishStorage(id);
  if (remaining === 0) await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "DATA_OPERATION_COMPLETED", metadata: { operationId: id, resumed: true } });
  return getOperation(id);
}

// Background safety net: any operation left between database commit and file
// clean-up (restart, crash) is finished by the scheduled job.
export async function resumePendingOperations() {
  const { rows } = await pool.query("SELECT id FROM data_operations WHERE status = 'DB_COMMITTED' ORDER BY executed_at LIMIT 20");
  let resumed = 0;
  for (const { id } of rows) { await finishStorage(id); resumed += 1; }
  return { resumed };
}

export async function getOperation(id) {
  const op = (await pool.query("SELECT * FROM data_operations WHERE id = $1", [id])).rows[0];
  if (!op) throw new NotFoundError("Operation not found.");
  const items = (await pool.query("SELECT status, count(*)::int AS n FROM data_operation_items WHERE operation_id = $1 GROUP BY status", [id])).rows;
  return { ...op, confirmation: CONFIRMATION[op.kind], files: Object.fromEntries(items.map((i) => [i.status, i.n])) };
}
export async function listOperations() {
  const { rows } = await pool.query("SELECT id, kind, scope, status, requested_by_name, created_at, executed_at, completed_at, result, error FROM data_operations ORDER BY created_at DESC LIMIT 50");
  const evidence = (await pool.query("SELECT operation_id, entity_type, entity_id, row_count, purged_at, actor_name FROM purge_evidence ORDER BY purged_at DESC LIMIT 100")).rows;
  return { operations: rows, evidence, confirmations: CONFIRMATION, modules: MODULES };
}

// --- routes (inside the authenticated CMS router) ---------------------------
const reply = (fn, status = 200) => asyncHandler(async (req, res) => { res.set("Cache-Control", "no-store"); res.status(status).json({ success: true, data: await fn(req) }); });
export const dataManagementRouter = Router();
const r = dataManagementRouter;
r.param("operationId", validateUuidParam("operationId"));
r.param("policyId", validateUuidParam("policyId"));
r.param("holdId", validateUuidParam("holdId"));
const RET = requirePermission("retention.manage");
r.get("/retention", requirePermission("retention.manage", "data_management.view"), reply(() => listRetention()));
r.post("/retention/policies", RET, requireStepUp(), reply((req) => createPolicy(req.user, parse(policySchema, req.body)), 201));
r.patch("/retention/policies/:policyId", RET, requireStepUp(), reply((req) => updatePolicy(req.user, req.params.policyId, parse(policyUpdateSchema, req.body))));
r.post("/retention/holds", RET, reply((req) => placeHold(req.user, parse(holdSchema, req.body)), 201));
r.post("/retention/holds/:holdId/release", RET, requireStepUp(), reply((req) => releaseHold(req.user, req.params.holdId, parse(z.object({ reason }).strict(), req.body).reason)));
const VIEW = requirePermission("data_management.view");
r.get("/data-operations", VIEW, reply(() => listOperations()));
r.get("/data-operations/:operationId", VIEW, reply((req) => getOperation(req.params.operationId)));
r.post("/data-operations/preview", VIEW, reply((req) => previewOperation(req.user, parse(previewSchema, req.body)), 201));
r.post("/data-operations/:operationId/execute", requirePermission("data_management.execute"), requireStepUp(), reply((req) => executeOperation(req.user, req.params.operationId, parse(executeSchema, req.body))));
r.post("/data-operations/:operationId/resume", requirePermission("data_management.execute"), reply((req) => resumeOperation(req.user, req.params.operationId)));
