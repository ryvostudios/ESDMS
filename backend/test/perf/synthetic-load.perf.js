import { test, before, after } from "node:test";
import argon2 from "argon2";
import pool from "../../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "../setup.js";
import { authHeader, apiRequest } from "../gate-pass-helpers.js";
import { currentDateInAppTimezone } from "../../src/shared/time/app-timezone.js";

// T-01 synthetic load measurement (not part of `npm test`). Run with:
//   npm test -- test/perf/synthetic-load.perf.js
// It gets the runner's disposable database on the isolated test cluster,
// seeds a company-sized synthetic dataset, times the dashboard, Action
// Center and notification endpoints, and prints the query plans of the
// notification feed. Local laptop numbers: indicative, not a production SLA.
const EMPLOYEES = Number(process.env.PERF_EMPLOYEES ?? 2000);
const DAYS = Number(process.env.PERF_DAYS ?? 60);
const NOTIFICATIONS_PER_USER = Number(process.env.PERF_NOTIFICATIONS ?? 150);
const RUNS = 7;
let server, users, tokens = {};
const today = currentDateInAppTimezone();

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  const t0 = Date.now();
  const hash = await argon2.hash(TEST_PASSWORD);
  await pool.query(`INSERT INTO users (email, password_hash, full_name, role_id, site_id, department_id)
    SELECT 'perf-' || g || '@test.eset.local', $1, 'Perf User ' || g, (SELECT id FROM roles WHERE name = 'EMPLOYEE'), $2, $3 FROM generate_series(1, $4) g`,
    [hash, users.mainSite, users.departmentA, EMPLOYEES]);
  await pool.query(`INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id)
    SELECT 'PERF-' || g, 'Perf Employee ' || g, $1, '2024-01-01', $2, (SELECT id FROM users WHERE email = 'perf-' || g || '@test.eset.local') FROM generate_series(1, $3) g`,
    [users.mainSite, users.hr, EMPLOYEES]);
  await pool.query(`INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id)
    SELECT id, $1, $2, '2024-01-01', $3 FROM employees WHERE employee_code LIKE 'PERF-%'`, [users.mainSite, users.departmentA, users.hr]);
  await pool.query(`INSERT INTO attendance_eligibility (employee_id, effective_from, reason, created_by_user_id)
    SELECT id, '2024-01-01', 'perf', $1 FROM employees WHERE employee_code LIKE 'PERF-%'`, [users.hr]);
  await pool.query(`INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at)
    SELECT $1, ($2::date - g), 'FINALIZED', now() FROM generate_series(1, $3) g ON CONFLICT DO NOTHING`, [users.mainSite, today, DAYS]);
  await pool.query(`INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, department_id, status_id)
    SELECT s.id, e.id, s.attendance_date, $1, $2, (SELECT id FROM attendance_statuses WHERE code = 'PRESENT')
      FROM attendance_sessions s CROSS JOIN employees e WHERE s.site_id = $1 AND e.employee_code LIKE 'PERF-%' ON CONFLICT DO NOTHING`, [users.mainSite, users.departmentA]);
  const lt = (await pool.query("INSERT INTO leave_types (name) VALUES ('Perf leave') RETURNING id")).rows[0].id;
  await pool.query(`INSERT INTO leave_requests (employee_id, kind, leave_type_id, start_date, end_date, requested_days, duration_units, status, reason)
    SELECT id, 'LEAVE', $1, $2::date + (row_number() OVER () % 40)::int, $2::date + (row_number() OVER () % 40)::int + 2, 3, 300,
           (ARRAY['SUBMITTED','APPROVED','REJECTED','CANCELLED'])[1 + (row_number() OVER () % 4)::int], 'perf'
      FROM employees WHERE employee_code LIKE 'PERF-%'`, [lt, today]);
  await pool.query(`INSERT INTO gate_passes (gate_pass_number, issuing_department_id, requested_by, destination, driver_name, driver_phone, vehicle_registration, purpose, created_by_user_id, site_id, status)
    SELECT 'PERF-GP-' || g, $1, 'Perf', 'Synthetic yard', 'Perf Driver', '+920000000000', 'PRF-' || g, 'SAMPLE', $2, $3, CASE WHEN g % 10 = 0 THEN 'PENDING_APPROVAL' ELSE 'DRAFT' END
      FROM generate_series(1, 3000) g`, [users.departmentA, users.teamLead, users.mainSite]);
  // Notification feed: N per synthetic user plus a heavy HR feed, 30 % read.
  await pool.query(`INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, recipient_user_id, recipient_site_id, idempotency_key, payload, status, created_at)
    SELECT 'IN_APP', (ARRAY['LEAVE_APPROVED','GATE_PASS_SUBMITTED','ATTENDANCE_FINALIZED','ANNOUNCEMENT_PUBLISHED'])[1 + g % 4], 'LEAVE_REQUEST', gen_random_uuid(), u.id, $1,
           'perf:' || u.id || ':' || g, '{}', 'SENT', now() - (g || ' hours')::interval
      FROM users u CROSS JOIN generate_series(1, $2) g WHERE u.email LIKE 'perf-%' OR u.id = $3`, [users.mainSite, NOTIFICATIONS_PER_USER, users.hr]);
  await pool.query(`INSERT INTO notification_reads (user_id, outbox_id) SELECT recipient_user_id, id FROM notification_outbox WHERE idempotency_key LIKE 'perf:%' AND random() < 0.3`);
  await pool.query("ANALYZE");
  const counts = (await pool.query(`SELECT (SELECT count(*) FROM employees)::int AS employees, (SELECT count(*) FROM attendance_records)::int AS attendance,
    (SELECT count(*) FROM leave_requests)::int AS leave, (SELECT count(*) FROM gate_passes)::int AS gate_passes,
    (SELECT count(*) FROM notification_outbox)::int AS outbox, (SELECT count(*) FROM notification_reads)::int AS reads`)).rows[0];
  console.log(`\nSeeded in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(counts)}`);
  for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", manager: "manager", employee: "perf-1" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
});

after(async () => {
  await server.close();
  await pool.end();
});

async function time(token, path) {
  const ms = [];
  let status;
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    status = (await apiRequest(server.baseUrl, "GET", `/api/v1${path}`, { token })).status;
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  return { path, status, median: ms[RUNS >> 1].toFixed(0), p90: ms[Math.floor(RUNS * 0.9)].toFixed(0) };
}

test("T-01 endpoint timings and notification query plans", async () => {
  const rows = [];
  for (const [who, path] of [
    ["employee", "/notifications/unread-count"], ["employee", "/notifications"], ["hr", "/notifications?unread=true"], ["hr", "/notifications?search=leave"],
    ["hr", "/dashboard"], ["hr", "/dashboard/attention"], ["hr", "/actions"], ["manager", "/actions"], ["ceo", "/actions/summary"],
    ["ceo", `/workforce-insights/overview?siteId=${users.mainSite}`], ["hr", "/workforce-insights/setup"], ["employee", "/dashboard"],
  ]) rows.push({ who, ...(await time(tokens[who], path)) });
  console.log("\n| Role | Endpoint | Status | Median ms | p90 ms |\n|---|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.who} | ${r.path.replace(users.mainSite, ":site")} | ${r.status} | ${r.median} | ${r.p90} |`);

  const hr = (await pool.query("SELECT id, site_id FROM users WHERE id = $1", [users.hr])).rows[0];
  for (const [label, sql] of [
    ["feed page", `SELECT n.id FROM notification_outbox n WHERE n.channel = 'IN_APP' AND (n.recipient_user_id = $1 OR (n.recipient_role = 'HR' AND n.recipient_site_id = $2)) ORDER BY n.created_at DESC, n.id LIMIT 20`],
    ["unread count", `SELECT count(*) FROM notification_outbox n WHERE n.channel = 'IN_APP' AND (n.recipient_user_id = $1 OR (n.recipient_role = 'HR' AND n.recipient_site_id = $2)) AND n.created_at > now() - interval '180 days' AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = $1 AND r.outbox_id = n.id)`],
  ]) {
    const plan = (await pool.query(`EXPLAIN (ANALYZE, COSTS OFF, TIMING ON, SUMMARY ON) ${sql}`, [hr.id, hr.site_id])).rows.map((r) => r["QUERY PLAN"]);
    console.log(`\n${label}:\n${plan.join("\n")}`);
  }
});

// Phase 7 (7H): report generation at the same synthetic size. The server
// runs in this process, so heap and RSS are measured here.
test("T-01 / 7H report export timings", async () => {
  const today = currentDateInAppTimezone();
  const month = `${today.slice(0, 7)}-01`;
  const prevEnd = new Date(Date.parse(`${month}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const prevStart = `${prevEnd.slice(0, 7)}-01`;
  const cases = [
    ["Monthly register (1 month)", { format: "XLSX", reports: [{ id: "attendance.monthly-register", filters: { siteId: users.mainSite, period: "CUSTOM", from: prevStart, to: prevEnd } }] }],
    ["Annual attendance summary", { format: "XLSX", reports: [{ id: "attendance.annual-summary", filters: { siteId: users.mainSite } }] }],
    ["Leave request register", { format: "XLSX", reports: [{ id: "leave.requests" }] }],
    ["Employee master", { format: "XLSX", reports: [{ id: "workforce.employee-master" }] }],
    ["Gate pass register", { format: "XLSX", reports: [{ id: "gate_pass.register", filters: { period: "CURRENT_YEAR" } }] }],
    ["Combined (5 reports)", { format: "COMBINED", reports: [{ id: "attendance.monthly-register", filters: { siteId: users.mainSite, period: "CUSTOM", from: prevStart, to: prevEnd } }, { id: "leave.requests" }, { id: "leave.balances" }, { id: "workforce.employee-master" }, { id: "workforce_insights.summary" }] }],
    ["ZIP (5 reports)", { format: "ZIP", reports: [{ id: "attendance.monthly-register", filters: { siteId: users.mainSite, period: "CUSTOM", from: prevStart, to: prevEnd } }, { id: "leave.requests" }, { id: "leave.balances" }, { id: "workforce.employee-master" }, { id: "workforce_insights.summary" }] }],
  ];
  const tokenFor = (label) => (label.startsWith("Gate") ? tokens.manager : tokens.ceo);
  console.log("\n| Export | Status | Seconds | Size KB | Rows | Heap Δ MB | RSS MB |\n|---|---|---|---|---|---|---|");
  for (const [label, body] of cases) {
    global.gc?.();
    const heap0 = process.memoryUsage().heapUsed;
    const t = performance.now();
    const response = await fetch(`${server.baseUrl}/api/v1/report-center/exports`, { method: "POST", headers: { Cookie: tokenFor(label), Origin: "http://localhost:5173", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const buffer = Buffer.from(await response.arrayBuffer());
    const seconds = ((performance.now() - t) / 1000).toFixed(2);
    const ref = response.headers.get("x-export-reference");
    const counts = ref ? (await pool.query("SELECT record_counts FROM report_exports WHERE id = $1", [ref])).rows[0]?.record_counts : null;
    const rows = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : "-";
    console.log(`| ${label} | ${response.status} | ${seconds} | ${Math.round(buffer.length / 1024)} | ${rows} | ${((process.memoryUsage().heapUsed - heap0) / 1048576).toFixed(0)} | ${(process.memoryUsage().rss / 1048576).toFixed(0)} |`);
  }
});
