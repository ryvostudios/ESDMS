import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import { parse, siteScope } from "./insights.scope.js";

// Advisory minimum staffing per site or department (P-09). Warnings only.
export async function listThresholds(actor, query) {
  const f = parse(z.object({ siteId: z.string().uuid().optional() }).strict(), query);
  const siteId = siteScope(actor, actor.permissions.has("workforce_insights.staffing.manage") ? "workforce_insights.staffing.manage" : "workforce_insights.calendar", f.siteId);
  const { rows } = await pool.query(
    `SELECT t.id, t.site_id, s.name AS site_name, t.department_id, d.name AS department_name, t.min_available, t.revision, t.updated_at
       FROM staffing_thresholds t JOIN sites s ON s.id = t.site_id LEFT JOIN departments d ON d.id = t.department_id
      WHERE t.is_active AND ($1::uuid IS NULL OR t.site_id = $1) ORDER BY s.name, d.name NULLS FIRST`, [siteId]);
  return rows;
}

const setSchema = z.object({ siteId: z.string().uuid(), departmentId: z.string().uuid().nullable(), minAvailable: z.number().int().min(1).max(10000).nullable() }).strict();

export async function setThreshold(actor, body) {
  const input = parse(setSchema, body);
  const siteId = siteScope(actor, "workforce_insights.staffing.manage", input.siteId);
  return withTransaction(async (client) => {
    if (input.departmentId) {
      const { rowCount } = await client.query("SELECT 1 FROM departments WHERE id = $1 AND site_id = $2", [input.departmentId, siteId]);
      if (!rowCount) throw new ValidationError("That department isn't at this site.");
    }
    const key = [siteId, input.departmentId ?? "00000000-0000-0000-0000-000000000000"];
    const { rows: [before] } = await client.query(
      "SELECT * FROM staffing_thresholds WHERE site_id = $1 AND COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid) = $2 FOR UPDATE", key);
    let row;
    if (before) {
      row = (await client.query(
        `UPDATE staffing_thresholds SET min_available = COALESCE($2, min_available), is_active = $3, revision = revision + 1, updated_by_user_id = $4, updated_at = CURRENT_TIMESTAMP
          WHERE id = $1 RETURNING *`, [before.id, input.minAvailable, input.minAvailable !== null, actor.id])).rows[0];
    } else if (input.minAvailable !== null) {
      row = (await client.query("INSERT INTO staffing_thresholds (site_id, department_id, min_available, updated_by_user_id) VALUES ($1,$2,$3,$4) RETURNING *",
        [siteId, input.departmentId, input.minAvailable, actor.id])).rows[0];
    } else return { removed: false };
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "STAFFING_THRESHOLD_CHANGED",
      metadata: { siteId, departmentId: input.departmentId, before: before?.is_active ? before.min_available : null, after: input.minAvailable } });
    return { id: row.id, minAvailable: row.is_active ? row.min_available : null };
  });
}
