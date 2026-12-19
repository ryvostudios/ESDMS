import pool from "../../config/database.js";

// System warnings for people who can act on them (no business content).
export const providers = [
  { id: "notifications.failed-deliveries", module: "notifications", label: "Failed notification deliveries", permissions: ["notifications.manage"],
    list: async () => {
      const { rows: [{ n, uncertain }] } = await pool.query(
        "SELECT count(*) FILTER (WHERE status = 'FAILED')::int AS n, count(*) FILTER (WHERE status = 'UNCERTAIN')::int AS uncertain FROM notification_outbox WHERE status IN ('FAILED','UNCERTAIN') AND created_at > now() - interval '30 days'");
      return n + uncertain === 0 ? [] : [{ id: "notifications:failures", title: `${n + uncertain} notification delivery issue(s) in the last 30 days`,
        summary: uncertain ? `${uncertain} may already have been delivered and won't be resent automatically` : null, status: "Needs a look", createdAt: null,
        category: "System warnings", count: n + uncertain, to: "/cms/notifications" }];
    } },
  { id: "notifications.failed-jobs", module: "notifications", label: "Background jobs that failed today", permissions: ["notifications.manage"],
    list: async () => (await pool.query("SELECT job, run_key, started_at FROM job_runs WHERE status = 'FAILED' AND started_at > now() - interval '2 days'")).rows.map((j) => ({
      id: `job:${j.job}:${j.run_key}`, title: `Background job failed: ${j.job}`, summary: `Run for ${j.run_key}`, status: "Failed", createdAt: j.started_at,
      category: "System warnings", to: "/cms/notifications" })) },
];
