import { VERIFIED_FULL_POINT_SQL } from "./recovery-point.js";
import pool from "../../config/database.js";

// Action Center items for backup staff. Read-only: each links to Backup &
// Recovery, where the work is done.
const TO = "/cms/backup";
export const providers = [
  { id: "backup.failed", module: "backup", label: "Failed or incomplete backups", permissions: ["backup.retry", "backup.view"],
    list: async () => (await pool.query(
      `SELECT id, kind, status, created_at FROM backup_runs WHERE status IN ('FAILED','PARTIAL','VERIFICATION_FAILED') AND created_at > now() - interval '14 days'
        AND NOT EXISTS (SELECT 1 FROM backup_runs n WHERE n.kind = backup_runs.kind AND n.created_at > backup_runs.created_at AND n.status = 'COMPLETED')
        ORDER BY created_at DESC LIMIT 20`)).rows.map((r) => ({ id: `backup-run:${r.id}`, title: `${{ FULL: "Full backup", DATABASE_ONLY: "Database backup", ARCHIVE: "Management archive" }[r.kind]} ${r.status === "PARTIAL" ? "incomplete" : "failed"}`,
      summary: null, status: { FAILED: "Failed", PARTIAL: "Incomplete", VERIFICATION_FAILED: "Not verified" }[r.status], priority: "HIGH", createdAt: r.created_at, category: "Backups", to: TO })) },
  { id: "backup.overdue", module: "backup", label: "Overdue backups", permissions: ["backup.run", "backup.view"],
    list: async () => {
      const { rows: [r] } = await pool.query(`SELECT max(verified_at) AS last, EXISTS (SELECT 1 FROM backup_destinations WHERE enabled AND archived_at IS NULL) AS configured FROM backup_runs WHERE ${VERIFIED_FULL_POINT_SQL}`);
      if (!r.configured) return [{ id: "backup:not-configured", title: "Backups aren't set up yet", summary: "Add a backup destination and enable the schedule", status: "Not configured", createdAt: null, category: "Backups", to: TO }];
      if (r.last && Date.now() - new Date(r.last).getTime() <= 8 * 86_400_000) return [];
      return [{ id: "backup:overdue", title: "No verified full backup in the last 8 days", summary: r.last ? `Last verified ${new Date(r.last).toISOString().slice(0, 10)}` : null, status: "Overdue", priority: "HIGH", createdAt: r.last, category: "Backups", to: TO }];
    } },
  { id: "backup.destinations", module: "backup", label: "Backup destinations needing attention", permissions: ["backup.destinations.manage"],
    list: async () => (await pool.query("SELECT id, label, status FROM backup_destinations WHERE enabled AND archived_at IS NULL AND status <> 'CONFIGURED'")).rows.map((d) => ({
      id: `backup-dest:${d.id}`, title: `Backup destination: ${d.label}`, summary: null, status: d.status === "DISCONNECTED" ? "Reconnect" : "Error", priority: "HIGH", createdAt: null, category: "Backups", to: TO })) },
  { id: "backup.schedules", module: "backup", label: "Scheduled jobs that keep failing", permissions: ["backup.configure", "notifications.manage"],
    list: async (actor) => (await pool.query("SELECT job, last_finished_at FROM job_schedules WHERE enabled AND last_status = 'FAILED'")).rows
      .filter((j) => (j.job.startsWith("backup.") ? actor.permissions.has("backup.configure") : actor.permissions.has("notifications.manage")))
      .map((j) => ({ id: `schedule:${j.job}`, title: `Scheduled job failing: ${j.job}`, summary: null, status: "Failed", priority: "HIGH", createdAt: j.last_finished_at, category: "Scheduler", to: j.job.startsWith("backup.") ? TO : "/cms/notifications" })) },
];
