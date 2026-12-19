import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { CEO_ROLE, IT_MANAGER_ROLE } from "../../shared/authorization/platform-authority.js";

// Protected IT Manager authority (docs/v2/DECISIONS.md V2-ADR-007).
// Designation is HR data; authority is a separate, CEO-approved grant:
//   HR (it_authority.request) asks for an employee's linked login;
//   the CEO (it_authority.approve) approves, rejects or later revokes.
// Nobody can request, approve or revoke for their own account.

export const requestSchema = z.object({ employeeId: z.string().uuid(), reason: z.string().trim().min(3).max(500) }).strict();
export const decisionSchema = z.object({ reason: z.string().trim().max(500).default("") }).strict();
export const revokeSchema = z.object({ userId: z.string().uuid(), nextRole: z.string().trim().min(2).max(60), reason: z.string().trim().min(3).max(500) }).strict();

export function parse(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new ValidationError("Invalid request.", z.flattenError(result.error));
  return result.data;
}

export async function overview(actor) {
  const scope = actor.role === CEO_ROLE ? null : actor.siteId;
  const managers = await pool.query(
    `SELECT u.id, u.full_name, u.email, u.is_active, s.name AS site_name
       FROM users u JOIN roles r ON r.id = u.role_id JOIN sites s ON s.id = u.site_id
      WHERE r.name = $1 ORDER BY u.full_name`,
    [IT_MANAGER_ROLE],
  );
  const requests = await pool.query(
    `SELECT q.id, q.status, q.reason, q.decision_reason, q.created_at, q.decided_at,
            t.id AS target_user_id, t.full_name AS target_name, ts.name AS target_site,
            e.employee_code, pos.name AS position_name,
            rq.full_name AS requested_by, dc.full_name AS decided_by
       FROM it_authority_requests q
       JOIN users t ON t.id = q.target_user_id
       JOIN sites ts ON ts.id = t.site_id
       LEFT JOIN employees e ON e.user_id = t.id
       LEFT JOIN LATERAL (
         SELECT p.name FROM employment_assignments ea JOIN positions p ON p.id = ea.position_id
          WHERE ea.employee_id = e.id AND ea.effective_date <= CURRENT_DATE
          ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1
       ) pos ON true
       LEFT JOIN users rq ON rq.id = q.requested_by_user_id
       LEFT JOIN users dc ON dc.id = q.decided_by_user_id
      WHERE $1::uuid IS NULL OR t.site_id = $1
      ORDER BY (q.status = 'PENDING') DESC, q.created_at DESC LIMIT 100`,
    [scope],
  );
  return {
    canApprove: actor.permissions.has("it_authority.approve"),
    managers: managers.rows.map((m) => ({ id: m.id, fullName: m.full_name, email: m.email, isActive: m.is_active, siteName: m.site_name })),
    requests: requests.rows,
  };
}

export async function requestAuthority(actor, { employeeId, reason }) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT e.id, e.primary_site_id, u.id AS user_id, u.is_active, r.name AS role
         FROM employees e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN roles r ON r.id = u.role_id
        WHERE e.id = $1 FOR UPDATE OF e`,
      [employeeId],
    );
    const employee = rows[0];
    if (!employee || (actor.role !== CEO_ROLE && employee.primary_site_id !== actor.siteId)) throw new NotFoundError("Employee not found.");
    if (!employee.user_id || !employee.is_active) throw new ValidationError("The employee needs an active login before IT authority can be requested.");
    if (employee.user_id === actor.id) throw new ForbiddenError("You cannot request IT authority for yourself.");
    if (employee.role === CEO_ROLE || employee.role === IT_MANAGER_ROLE) throw new ValidationError("This account already has protected authority.");
    const inserted = await client.query(
      `INSERT INTO it_authority_requests (target_user_id, requested_by_user_id, reason) VALUES ($1, $2, $3) RETURNING id`,
      [employee.user_id, actor.id, reason],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("A request for this employee is already waiting for the CEO.");
      throw error;
    });
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetUserId: employee.user_id, targetEmployeeId: employee.id,
      action: "IT_AUTHORITY_REQUESTED", metadata: { requestId: inserted.rows[0].id, reason },
    });
    return { id: inserted.rows[0].id };
  });
}

async function lockPending(client, requestId) {
  const { rows } = await client.query("SELECT * FROM it_authority_requests WHERE id = $1 FOR UPDATE", [requestId]);
  if (!rows[0]) throw new NotFoundError("Request not found.");
  if (rows[0].status !== "PENDING") throw new ConflictError("This request has already been decided.");
  return rows[0];
}

export async function approve(actor, requestId, { reason }) {
  return withTransaction(async (client) => {
    const request = await lockPending(client, requestId);
    if (request.target_user_id === actor.id) throw new ForbiddenError("You cannot approve IT authority for yourself.");
    const { rows } = await client.query(
      "SELECT u.id, u.is_active, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 FOR UPDATE OF u",
      [request.target_user_id],
    );
    const target = rows[0];
    if (!target?.is_active) throw new ValidationError("The account is no longer active.");
    if (target.role === CEO_ROLE) throw new ForbiddenError("CEO accounts are not changed this way.");
    // Role change + session revocation: existing sessions of the target must
    // sign in again under their new authority.
    await client.query(
      "UPDATE users SET role_id = (SELECT id FROM roles WHERE name = $2), session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [target.id, IT_MANAGER_ROLE],
    );
    await client.query(
      "UPDATE it_authority_requests SET status = 'APPROVED', decided_by_user_id = $2, decision_reason = $3, decided_at = CURRENT_TIMESTAMP WHERE id = $1",
      [requestId, actor.id, reason || null],
    );
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetUserId: target.id, action: "IT_AUTHORITY_GRANTED",
      metadata: { requestId, previousRole: target.role, reason: reason || null },
    });
    return { id: requestId, status: "APPROVED" };
  });
}

export async function reject(actor, requestId, { reason }, status = "REJECTED") {
  return withTransaction(async (client) => {
    const request = await lockPending(client, requestId);
    if (status === "CANCELLED" && request.requested_by_user_id !== actor.id) throw new ForbiddenError("Only the requester can withdraw this request.");
    await client.query(
      "UPDATE it_authority_requests SET status = $4, decided_by_user_id = $2, decision_reason = $3, decided_at = CURRENT_TIMESTAMP WHERE id = $1",
      [requestId, actor.id, reason || null, status],
    );
    if (status === "REJECTED") {
      await recordGovernanceAudit(client, {
        actorUserId: actor.id, targetUserId: request.target_user_id, action: "IT_AUTHORITY_REJECTED",
        metadata: { requestId, reason: reason || null },
      });
    }
    return { id: requestId, status };
  });
}

export async function revoke(actor, { userId, nextRole, reason }) {
  if (userId === actor.id) throw new ForbiddenError("You cannot change your own authority.");
  if (nextRole === CEO_ROLE || nextRole === IT_MANAGER_ROLE) throw new ValidationError("Choose an ordinary role.");
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      "SELECT u.id, u.site_id, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 FOR UPDATE OF u",
      [userId],
    );
    if (rows[0]?.role !== IT_MANAGER_ROLE) throw new NotFoundError("IT Manager not found.");
    const role = await client.query("SELECT id FROM roles WHERE name = $1 AND is_active AND (site_id IS NULL OR site_id = $2)", [nextRole, rows[0].site_id]);
    if (!role.rowCount) throw new ValidationError("Invalid or inactive role.");
    await client.query(
      "UPDATE users SET role_id = $2, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [userId, role.rows[0].id],
    );
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetUserId: userId, action: "IT_AUTHORITY_REVOKED", metadata: { nextRole, reason },
    });
    return { userId, role: nextRole };
  });
}
