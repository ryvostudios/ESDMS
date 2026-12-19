import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { notifyUsers } from "../../shared/notifications/notify.js";
import { resolveEligibleRecipients } from "../../shared/notifications/recipient-resolver.js";
import { onlyViewers } from "./gate-pass.recipients.js";

// Overdue vehicle returns (V2 Phase 6): a pass still VEHICLE_OUTSIDE after
// its expected return date. Reads current state at run time, so a return
// recorded meanwhile is never reminded; one notice per pass (idempotent).
// Only the requester and approvers who can still open the pass are told.
export async function remindOverdueReturns({ today }) {
  const { rows } = await pool.query(
    `SELECT id, gate_pass_number, site_id, issuing_department_id, created_by_user_id, expected_return_date FROM gate_passes
      WHERE status = 'VEHICLE_OUTSIDE' AND expected_return_date IS NOT NULL AND expected_return_date < $1 LIMIT 500`, [today]);
  let sent = 0;
  for (const gp of rows) {
    sent += await withTransaction(async (client) => {
      const approvers = await resolveEligibleRecipients({ capabilityCode: "gate_pass.approve", siteId: gp.site_id, executor: client });
      return notifyUsers(client, await onlyViewers(client, gp, [gp.created_by_user_id, ...approvers]), { eventType: "GATE_PASS_RETURN_OVERDUE", entityType: "GATE_PASS", entityId: gp.id,
        siteId: gp.site_id, payload: { gatePassNumber: gp.gate_pass_number, expectedReturnDate: gp.expected_return_date }, key: `gp-overdue:${gp.id}` });
    });
  }
  return { overdue: rows.length, notified: sent };
}
