import pool from "../../config/database.js";
import config from "../../config/env.js";
import { assertRowLimit } from "../reports/filters.js";
import { branding, FILLS, tableReport } from "../reports/workbook.js";
import { manageList } from "./announcements.service.js";
import { definitionOf } from "./registry.js";

// Notification reports. Delivery activity is metadata only: channel, event,
// status, attempts and times; never message content, recipients' phone
// numbers or push endpoints.
const FILL = { SENT: FILLS.GOOD, FAILED: FILLS.BAD, UNCERTAIN: FILLS.WARN, SIMULATED: FILLS.INFO, DISABLED: FILLS.MUTED, VOID: FILLS.MUTED };

async function delivery(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT channel, event_type, status, attempts, created_at, last_error FROM notification_outbox
      WHERE (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 ORDER BY created_at LIMIT 50001`, [f.from, f.to, config.appTimezone]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Notification delivery activity", context: `${f.from} to ${f.to} · metadata only`,
    columns: [{ key: "created_at", header: "Created", type: "datetime", width: 17 }, { key: "channel", header: "Channel", width: 10 }, { key: "event", header: "Notice", width: 36 },
      { key: "status", header: "Status", width: 12, fill: (r) => FILL[r.status] }, { key: "attempts", header: "Attempts", type: "number" }, { key: "last_error", header: "Problem", width: 30 }],
    rows: rows.map((r) => ({ ...r, event: definitionOf(r.event_type)?.title ?? r.event_type })),
    summary: Object.keys(FILL).map((k) => [k, rows.filter((r) => r.status === k).length]).filter(([, n]) => n > 0) });
  return { count: rows.length };
}

async function failedJobs(actor, f, { workbook }) {
  const { rows } = await pool.query("SELECT job, run_key, trigger, attempts, error, started_at, finished_at FROM job_runs WHERE status = 'FAILED' AND run_key BETWEEN $1 AND $2 ORDER BY started_at", [f.from, f.to]);
  tableReport(workbook, { brand: await branding(), title: "Failed background jobs", context: `${f.from} to ${f.to}`,
    columns: [{ key: "job", header: "Job", width: 30 }, { key: "run_key", header: "Day", width: 12 }, { key: "trigger", header: "Started by", width: 12 }, { key: "attempts", header: "Runs", type: "number" },
      { key: "error", header: "Problem", width: 36 }, { key: "started_at", header: "Started", type: "datetime", width: 17 }, { key: "finished_at", header: "Finished", type: "datetime", width: 17 }], rows });
  return { count: rows.length };
}

// The announcements the actor may manage (their categories and scope).
async function announcements(actor, f, { workbook }) {
  const rows = (await manageList(actor)).filter((a) => (!f.from || !a.publishAt || new Date(a.publishAt).toISOString().slice(0, 10) <= f.to) && (!f.to || !a.expiresAt || new Date(a.expiresAt).toISOString().slice(0, 10) >= f.from));
  tableReport(workbook, { brand: await branding(), title: "Company announcements", context: `${f.from} to ${f.to}`, freezeColumns: 1,
    columns: [{ key: "title", header: "Title", width: 36 }, { key: "category", header: "Type", width: 12 }, { key: "status", header: "Status", width: 11 }, { key: "priority", header: "Priority", width: 11 },
      { key: "publishAt", header: "Published", type: "datetime", width: 17 }, { key: "expiresAt", header: "Removed after", type: "datetime", width: 17 }, { key: "audience", header: "Audience", width: 30 }, { key: "body", header: "Text", width: 60 }],
    rows: rows.map((a) => ({ ...a, audience: [a.siteId ? "One site" : "Company-wide", a.departmentId ? "one department" : null, a.roles?.length ? `roles: ${a.roles.join(", ")}` : null].filter(Boolean).join(", ") })) });
  return { count: rows.length };
}

const period = { default: "CURRENT_MONTH", maxDays: 366 };
export const providers = [
  { id: "notifications.delivery", module: "notifications", category: "NOTIFICATIONS", title: "Notification delivery activity", confidentiality: "INTERNAL", permissions: ["notifications.manage"], scopes: ["company"],
    description: "Every notification delivery in the period by channel and status (no content or recipients).", filters: { period }, render: delivery },
  { id: "notifications.failed-jobs", module: "notifications", category: "NOTIFICATIONS", title: "Failed background jobs", confidentiality: "INTERNAL", permissions: ["notifications.manage"], scopes: ["company"],
    description: "Reminder and background jobs that failed in the period.", filters: { period }, render: failedJobs },
  { id: "notifications.announcements", module: "notifications", category: "NOTIFICATIONS", title: "Company announcements", confidentiality: "INTERNAL",
    permissions: ["announcements.company.publish", "announcements.technical.publish"], scopes: ["site", "company"],
    description: "Announcements you can manage, with status, dates, audience and text.", filters: { period: { default: "CURRENT_YEAR", maxDays: 731 } }, render: announcements },
];
