import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { notifyUsers } from "../../shared/notifications/notify.js";

// Employee document expiry reminders (V2 Phase 6): the latest version of
// each document with an expiry date, reminded at the nearest configured
// threshold (the same HR-configurable thresholds as entitlements, default
// 30/7/1). Only to the employee, and only for document types employees may
// see. Idempotent per document and threshold.
export async function remindExpiringDocuments({ today }) {
  const { rows: [settings] } = await pool.query("SELECT expiry_reminder_days FROM entitlement_settings");
  const thresholds = [...(settings?.expiry_reminder_days ?? [])].sort((a, b) => a - b);
  if (!thresholds.length) return { reminded: 0 };
  const { rows } = await pool.query(
    `SELECT d.id, d.expiry_date, dt.name AS document_type_name, e.user_id, e.primary_site_id
       FROM (SELECT DISTINCT ON (employee_id, document_type_id) * FROM employee_documents WHERE withdrawn_at IS NULL ORDER BY employee_id, document_type_id, version DESC) d
       JOIN employee_document_types dt ON dt.id = d.document_type_id AND dt.employee_can_view
       JOIN employees e ON e.id = d.employee_id AND e.status = 'ACTIVE' AND e.user_id IS NOT NULL
      WHERE d.expiry_date > $1::date AND d.expiry_date <= $1::date + $2::int LIMIT 2000`, [today, thresholds.at(-1)]);
  let reminded = 0;
  await withTransaction(async (client) => {
    for (const d of rows) {
      const daysLeft = (Date.parse(`${d.expiry_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
      const threshold = thresholds.find((t) => daysLeft <= t);
      reminded += await notifyUsers(client, [d.user_id], { eventType: "DOCUMENT_EXPIRING", entityType: "EMPLOYEE_DOCUMENT", entityId: d.id,
        siteId: d.primary_site_id, payload: { documentTypeName: d.document_type_name, expiryDate: d.expiry_date }, key: `doc-expiry:${d.id}:${threshold}` });
    }
  });
  return { reminded };
}
