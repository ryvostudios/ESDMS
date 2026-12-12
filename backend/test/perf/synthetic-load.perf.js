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
  console.log(JSON.stringify({perfEnvironment:{node:process.version,arch:process.arch,platform:process.platform,employees:EMPLOYEES,attendanceDays:DAYS,notificationsPerUser:NOTIFICATIONS_PER_USER,gcDiagnostic:typeof global.gc === "function"}}));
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

// Optional diagnostic adds forced collection and concurrent export sampling.
// NODE_OPTIONS=--expose-gc PERF_MEMORY=1 PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js
if (process.env.PERF_MEMORY === "1") test("Phase 9 export memory retention and admission under concurrent load", async () => {
  const { default: assert } = await import("node:assert/strict");
  const { LIMITS, runExport } = await import("../../src/shared/reports/center.service.js");
  const { getUserProfileById } = await import("../../src/shared/users/user-profile.repository.js");
  assert.equal(typeof global.gc, "function", "run with NODE_OPTIONS=--expose-gc");
  const extra = (await pool.query(`INSERT INTO users(email,password_hash,full_name,role_id,site_id,department_id)
    SELECT 'perf-export-' || g || '@test.eset.local', password_hash, 'Synthetic Export ' || g, role_id, site_id, department_id
      FROM users CROSS JOIN generate_series(1,2) g WHERE users.id=$1 RETURNING id`, [users.hr])).rows;
  const actors = [];
  for (const id of [users.ceo, users.hr, ...extra.map(r => r.id)]) {
    const u = await getUserProfileById(id);
    actors.push({ id: u.id, role: u.role, siteId: u.site_id, departmentId: u.department_id, employeeId: u.employee_id, permissions: new Set(u.permissions) });
  }
  const request = { format: "COMBINED", reports: [
    { id: "attendance.monthly-register", filters: { siteId: users.mainSite } },
    { id: "leave.requests" }, { id: "leave.balances" }, { id: "workforce.employee-master" }, { id: "workforce_insights.summary" },
  ] };
  const snapshot = () => Object.fromEntries(Object.entries(process.memoryUsage()).map(([k,v]) => [k, Math.round(v / 1048576)]));
  const collect = async () => { await new Promise(r => setImmediate(r)); global.gc(); await new Promise(r => setImmediate(r)); global.gc(); return snapshot(); };
  async function sample(label, count) {
    const baseline = await collect();
    let peak = snapshot();
    const timer = setInterval(() => { const m = snapshot(); for (const k of Object.keys(m)) peak[k] = Math.max(peak[k],m[k]); },25);
    const start = performance.now();
    let outcomes;
    try {
      outcomes = await Promise.all(actors.slice(0,count).map(async actor => {
        try { const result = await runExport(actor,request); return { status: 200, bytes: result.buffer.length }; }
        catch (e) { return { status: e.statusCode ?? 500 }; }
      }));
    } finally { clearInterval(timer); }
    const elapsed = Math.round(performance.now()-start);
    const atCompletion = snapshot();
    const afterGc = await collect();
    await new Promise(r => setTimeout(r,1000));
    const afterIdleGc = await collect();
    console.log(JSON.stringify({ measurement:label, count, employees:EMPLOYEES, baseline, peak, atCompletion, afterGc, afterIdleGc, milliseconds:elapsed, outcomes }));
    return outcomes;
  }
  assert.equal((await sample("single combined direct-service",1))[0].status,200);
  const concurrent = await sample(`four actors competing for ${LIMITS.concurrentGlobal} export slot(s)`,4);
  assert.deepEqual(concurrent.map(x => x.status).sort(),[...Array(LIMITS.concurrentGlobal).fill(200),...Array(4-LIMITS.concurrentGlobal).fill(429)]);
  assert.equal((await sample("single repeat after concurrency",1))[0].status,200);
});

if (process.env.PERF_WORKFLOWS === "1") test("Phase 9 login, directory and attendance write workflow timings",async()=>{
  const {default:assert}=await import("node:assert/strict");
  const events=[];
  async function measure(label,method,path,body){
    const start=performance.now();
    const result=await apiRequest(server.baseUrl,method,"/api/v1"+path,{token:tokens.ceo,body});
    events.push({label,employees:EMPLOYEES,status:result.status,milliseconds:Math.round(performance.now()-start)});
    assert.equal(result.status,200,label+" must pass");return result.body.data;
  }
  await measure("password sign-in","POST","/auth/login",{email:"ceo@test.eset.local",password:TEST_PASSWORD});
  await measure("session verification","GET","/auth/me");
  await measure("employee directory first page","GET","/employees");
  const sheet=await measure("attendance roster","GET",`/attendance/sheet?siteId=${users.mainSite}&date=${today}`);
  assert.equal(sheet.rows.length,EMPLOYEES);
  const statusId=(await pool.query("SELECT id FROM attendance_statuses WHERE code='PRESENT'")).rows[0].id;
  let revision=sheet.session?.revision??0;
  for(let offset=0;offset<sheet.rows.length;offset+=1000){
    const saved=await measure(`attendance draft batch ${1+offset/1000}`,"PUT","/attendance/sheet",{siteId:users.mainSite,date:today,baseRevision:revision,entries:sheet.rows.slice(offset,offset+1000).map(r=>({employeeId:r.employeeId,statusId}))});
    revision=saved.revision;
  }
  const saved={revision};
  await measure("attendance finalization","POST","/attendance/sheet/finalize",{siteId:users.mainSite,date:today,revision:saved.revision});
  const eventsCount=(await pool.query("SELECT count(*)::int n FROM attendance_events WHERE attendance_date=$1 AND event_type='FINALIZED'",[today])).rows[0].n;
  assert.equal(eventsCount,EMPLOYEES);
  await measure("finalization retry","POST","/attendance/sheet/finalize",{siteId:users.mainSite,date:today,revision:saved.revision});
  assert.equal((await pool.query("SELECT count(*)::int n FROM attendance_events WHERE attendance_date=$1 AND event_type='FINALIZED'",[today])).rows[0].n,EMPLOYEES);
  await measure("leave review queue","GET","/leave/queue");
  await measure("workforce calendar","GET",`/workforce-insights/calendar?siteId=${users.mainSite}&from=${today}&to=${today}`);
  const {runAccrual}=await import("../../src/modules/rotation/rotation.accrual.js");
  const accrualStarted=performance.now();const accrued=await runAccrual();
  events.push({label:"rotation accrual (no configured employees)",milliseconds:Math.round(performance.now()-accrualStarted),result:accrued});
  if (process.env.PERF_ROTATION_EMPLOYEES) {
    const configured = Math.min(EMPLOYEES, Number(process.env.PERF_ROTATION_EMPLOYEES));
    assert.ok(Number.isInteger(configured) && configured > 0);
    // Explicitly synthetic 26:4 rule, never an official company policy.
    const policy = (await pool.query("INSERT INTO rotation_policies(name,work_days,off_days) VALUES('Synthetic performance policy',26,4) RETURNING id")).rows[0].id;
    await pool.query(`INSERT INTO rotation_policy_versions(policy_id,version,effective_from,required_units,earned_units,category_credits)
      VALUES($1,1,$2::date-$3::int,2600,400,'{"PRESENT":100}')`, [policy,today,DAYS]);
    await pool.query(`INSERT INTO rotation_enrollments(employee_id,policy_id,accrual_from,opening_confirmed_at,reason)
      SELECT id,$1,$2::date-$3::int,now(),'Synthetic benchmark confirmed zero opening'
      FROM employees WHERE employee_code LIKE 'PERF-%' ORDER BY id LIMIT $4`,[policy,today,DAYS,configured]);
    await pool.query(`UPDATE module_event_cursors SET pending_subjects=ARRAY(
      SELECT employee_id FROM rotation_enrollments WHERE policy_id=$1) WHERE consumer='rotation.attendance'`,[policy]);
    let start=performance.now();const result=await runAccrual();
    events.push({label:"rotation reconciliation with confirmed synthetic enrollments",employees:EMPLOYEES,enrolled:configured,milliseconds:Math.round(performance.now()-start),result});
    assert.equal(result.processed,configured);
    assert.equal(result.created,configured*Math.floor(DAYS/26));
    start=performance.now();const retry=await runAccrual();
    events.push({label:"rotation reconciliation overlap retry",enrolled:configured,milliseconds:Math.round(performance.now()-start),result:retry});
    assert.equal(retry.created,0);assert.equal(retry.reversed,0);
  }
  console.log(JSON.stringify({workflowMeasurements:events}));
});

// Phase 9.1 (Task 4): the API as a SEPARATE production-mode process, so the
// harness's own memory (fixtures, test runner) never counts. Load comes over
// HTTP from this process; the child reports its memory and pool counts
// through test/perf/memory-probe.mjs. Run:
//   PERF_EXTERNAL_API=1 PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js
// Optional: PERF_API_LIMITS="1,3" (export limits to compare),
// PERF_API_HEAP_MB=<n> (V8 heap cap, a stand-in for a container limit),
// PERF_DB_CA=<ca.pem> (production mode requires verified TLS to PostgreSQL).
if (process.env.PERF_EXTERNAL_API === "1") test("Phase 9.1 isolated production-mode API under mixed load", { timeout: 1_800_000 }, async () => {
  const { default: assert } = await import("node:assert/strict");
  const { spawn, spawnSync } = await import("node:child_process");
  const crypto = await import("node:crypto");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { signRequest } = await import("../../src/shared/jobs/scheduler-signature.js");
  const backend = path.resolve(import.meta.dirname, "../..");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "esdms-extload-"));
  const ORIGIN = "https://esdms.example.test";

  // Production-like database identity: the restricted runtime role.
  const runtimePassword = crypto.randomBytes(24).toString("base64url");
  const admin = new URL(process.env.DATABASE_URL);
  const provision = spawnSync("psql", ["--no-psqlrc", "--quiet", "--file", path.join(backend, "scripts/provision-db-roles.sql")], { encoding: "utf8",
    env: { PATH: process.env.PATH, PGHOST: admin.hostname, PGPORT: admin.port, PGUSER: decodeURIComponent(admin.username), PGPASSWORD: decodeURIComponent(admin.password), PGDATABASE: admin.pathname.slice(1), ESDMS_RUNTIME_PASSWORD: runtimePassword } });
  assert.equal(provision.status, 0, "runtime provisioning");
  const runtimeUrl = new URL(admin); runtimeUrl.username = "esdms_runtime"; runtimeUrl.password = runtimePassword;

  // Two more export users (HR copies) so four distinct users compete, and
  // confirmed synthetic rotation enrollments for reconciliation.
  await pool.query(`INSERT INTO users(email,password_hash,full_name,role_id,site_id,department_id)
    SELECT 'perf-ext-' || g || '@test.eset.local', password_hash, 'Synthetic Export ' || g, role_id, site_id, department_id
      FROM users CROSS JOIN generate_series(1,2) g WHERE users.id=$1 ON CONFLICT DO NOTHING`, [users.hr]);
  const policy = (await pool.query("INSERT INTO rotation_policies(name,work_days,off_days) VALUES('Synthetic external-load policy',26,4) RETURNING id")).rows[0].id;
  await pool.query(`INSERT INTO rotation_policy_versions(policy_id,version,effective_from,required_units,earned_units,category_credits) VALUES($1,1,$2::date-$3::int,2600,400,'{"PRESENT":100}')`, [policy, today, DAYS]);
  await pool.query(`INSERT INTO rotation_enrollments(employee_id,policy_id,accrual_from,opening_confirmed_at,reason)
    SELECT id,$1,$2::date-$3::int,now(),'Synthetic benchmark confirmed zero opening' FROM employees WHERE employee_code LIKE 'PERF-%'
      AND NOT EXISTS (SELECT 1 FROM rotation_enrollments r WHERE r.employee_id = employees.id)`, [policy, today, DAYS]);

  const month = `${today.slice(0, 7)}-01`;
  const prevEnd = new Date(Date.parse(`${month}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const prevStart = `${prevEnd.slice(0, 7)}-01`;
  const fiveReports = [{ id: "attendance.monthly-register", filters: { siteId: users.mainSite, period: "CUSTOM", from: prevStart, to: prevEnd } },
    { id: "leave.requests" }, { id: "leave.balances" }, { id: "workforce.employee-master" }, { id: "workforce_insights.summary" }];
  const pct = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]) : null; };
  const results = [];
  const limits = (process.env.PERF_API_LIMITS ?? "1,3").split(",").map(Number);

  for (const limit of limits) {
    const probe = path.join(work, `probe-${limit}.jsonl`);
    const port = 40000 + Math.floor(Math.random() * 20000);
    const jobToken = crypto.randomBytes(32).toString("hex");
    const nodeArgs = ["--import", "./test/perf/memory-probe.mjs"];
    if (process.env.PERF_API_HEAP_MB) nodeArgs.push(`--max-old-space-size=${Number(process.env.PERF_API_HEAP_MB)}`);
    const child = spawn(process.execPath, [...nodeArgs, "src/server.js"], { cwd: backend, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, NODE_ENV: "production", NODE_OPTIONS: "", HOST: "::ffff:127.0.0.1", PORT: String(port), DATABASE_URL: runtimeUrl.toString(),
      FRONTEND_ORIGIN: ORIGIN, APP_PUBLIC_URL: ORIGIN, API_PUBLIC_URL: "https://api.esdms.example.test", TRUST_PROXY_HOPS: "1",
      STORAGE_PROVIDER: "local-single-instance-accepted-risk", STORAGE_DIR: path.join(work, "storage"), JOB_RUNNER_TOKEN: jobToken,
      REPORT_EXPORT_CONCURRENCY: String(limit), PERF_PROBE_FILE: probe,
      // Production verifies database TLS; PERF_DB_CA names the CA the local cluster uses.
      ...(process.env.PERF_DB_CA ? { NODE_EXTRA_CA_CERTS: process.env.PERF_DB_CA } : {}) } });
    let log = ""; let exited = null;
    child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
    child.on("exit", (code, signal) => { exited = { code, signal }; });
    const base = `http://127.0.0.1:${port}/api/v1`;
    for (let i = 0; i < 200 && !exited; i++) {
      if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(exited, null, `API child exited during start: ${log.slice(-1500)}`);
    const ready = await (await fetch(`${base}/health/ready`)).json();
    assert.equal(ready.data?.ready, true, JSON.stringify(ready).slice(0, 400));

    const cookieOf = async (email) => {
      const r = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify({ email, password: TEST_PASSWORD }) });
      assert.equal(r.status, 200, `login ${email}`);
      return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    };
    const who = {};
    for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", manager: "manager", employee: "perf-1", x1: "perf-ext-1", x2: "perf-ext-2" })) who[k] = await cookieOf(`${e}@test.eset.local`);
    const call = async (cookie, method, p, body) => {
      const t = performance.now();
      const r = await fetch(`${base}${p}`, { method, headers: { Cookie: cookie, Origin: ORIGIN, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const bytes = (await r.arrayBuffer()).byteLength;
      return { status: r.status, ms: performance.now() - t, bytes };
    };
    const ordinary = [[who.employee, "/auth/me"], [who.employee, "/notifications/unread-count"], [who.employee, "/dashboard"], [who.hr, "/dashboard"],
      [who.hr, "/actions"], [who.hr, "/employees?page=1"], [who.ceo, "/actions/summary"], [who.hr, `/attendance/sheet?siteId=${users.mainSite}&date=${today}`]];
    const phases = [];
    const phase = async (name, fn) => { const start = Date.now(); const out = await fn(); phases.push({ name, start, end: Date.now(), out }); return out; };
    const background = (until) => (async () => {
      const lat = []; const statuses = {};
      while (!until.done) for (const [c, p] of ordinary) { const r = await call(c, "GET", p); lat.push(r.ms); statuses[r.status] = (statuses[r.status] ?? 0) + 1; if (until.done) break; }
      return { requests: lat.length, p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1), statuses };
    })();

    await new Promise((r) => setTimeout(r, 3000));
    await phase("idle", async () => { await new Promise((r) => setTimeout(r, 2000)); return {}; });
    await phase("ordinary requests (8 parallel clients x 5 rounds)", async () => {
      const lat = []; const statuses = {};
      const byPath = {};
      await Promise.all(Array.from({ length: 8 }, async () => { for (let i = 0; i < 5; i++) for (const [c, p] of ordinary) {
        const r = await call(c, "GET", p); lat.push(r.ms); statuses[r.status] = (statuses[r.status] ?? 0) + 1;
        const k = p.split("?")[0]; (byPath[k] ??= { ms: [], status: r.status }).ms.push(r.ms);
      } }));
      return { requests: lat.length, p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1), statuses,
        perEndpoint: Object.fromEntries(Object.entries(byPath).map(([k, v]) => [k, { status: v.status, p50: pct(v.ms, 0.5), p95: pct(v.ms, 0.95) }])) };
    });
    for (const [name, body] of [["4 concurrent combined workbooks", { format: "COMBINED", reports: fiveReports }], ["4 concurrent ZIP exports", { format: "ZIP", reports: fiveReports }]]) {
      await phase(name, async () => {
        const until = { done: false }; const bg = background(until);
        const exports = await Promise.all([who.ceo, who.hr, who.x1, who.x2].map((c) => call(c, "POST", "/report-center/exports", body)));
        until.done = true;
        return { exports: exports.map((e) => ({ status: e.status, ms: Math.round(e.ms), kb: Math.round(e.bytes / 1024) })), ordinaryDuring: await bg };
      });
    }
    await phase("4 concurrent contextual module exports", async () => {
      const until = { done: false }; const bg = background(until);
      const exports = await Promise.all([
        call(who.ceo, "GET", "/reports/workforce/employee-master.xlsx"),
        call(who.hr, "GET", `/attendance/reports/monthly-register?siteId=${users.mainSite}&from=${prevStart}&to=${prevEnd}`),
        call(who.x1, "GET", "/leave/reports/requests"),
        call(who.x2, "GET", `/attendance/reports/annual-summary?siteId=${users.mainSite}&from=${today.slice(0, 4)}-01-01&to=${today}`),
      ]);
      until.done = true;
      return { exports: exports.map((e) => ({ status: e.status, ms: Math.round(e.ms), kb: Math.round(e.bytes / 1024) })), ordinaryDuring: await bg };
    });
    await pool.query(`INSERT INTO module_event_cursors (consumer, pending_subjects)
      VALUES ('rotation.attendance', ARRAY(SELECT employee_id FROM rotation_enrollments WHERE policy_id = $1))
      ON CONFLICT (consumer) DO UPDATE SET pending_subjects = EXCLUDED.pending_subjects`, [policy]);
    await phase("rotation reconciliation (signed job trigger)", async () => {
      const body = JSON.stringify({ job: "rotation.accrual" });
      const s = signRequest(body, jobToken);
      const t = performance.now();
      const r = await fetch(`${base}/system/jobs/run`, { method: "POST", headers: { "Content-Type": "application/json", "X-ESDMS-Timestamp": s.timestamp, "X-ESDMS-Nonce": s.nonce, "X-ESDMS-Signature": s.signature }, body });
      const json = await r.json().catch(() => null);
      const out = { status: r.status, ms: Math.round(performance.now() - t), result: json?.data?.[0]?.result ?? json?.data?.[0] ?? null };
      await new Promise((r2) => setTimeout(r2, 200));
      return out;
    });
    await phase("recovery (10 s idle)", async () => { await new Promise((r) => setTimeout(r, 10_000)); return {}; });
    const { rows: [db] } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'esdms_runtime'");
    child.kill("SIGTERM");
    await new Promise((r) => (exited ? r() : child.once("exit", r)));

    const samples = fs.readFileSync(probe, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const MB = (b) => Math.round(b / 1048576);
    const table = phases.map((p) => {
      const inPhase = samples.filter((s) => s.t >= p.start && s.t <= p.end);
      const peak = (k) => (inPhase.length ? Math.max(...inPhase.map((s) => s[k] ?? 0)) : null);
      const last = inPhase.at(-1);
      // macOS compresses idle pages out of RSS; heapTotal + external is the
      // conservative figure for a Linux container that charges all of it.
      const native = inPhase.length ? Math.max(...inPhase.map((s) => s.heapTotal + s.external)) : 0;
      return { phase: p.name, seconds: Number(((p.end - p.start) / 1000).toFixed(1)), peakRssMB: MB(peak("rss")), peakHeapMB: MB(peak("heapUsed")),
        peakHeapTotalPlusExternalMB: MB(native),
        endRssMB: last ? MB(last.rss) : null, endHeapMB: last ? MB(last.heapUsed) : null, peakPoolTotal: peak("poolTotal"), peakPoolWaiting: peak("poolWaiting"), ...p.out };
    });
    const rejected = phases.flatMap((p) => p.out.exports ?? []).filter((e) => e.status === 429).length;
    results.push({ limit, heapCapMB: Number(process.env.PERF_API_HEAP_MB) || null, crashed: exited?.signal && exited.signal !== "SIGTERM" ? exited : null, rejectedExports: rejected, runtimeConnectionsAtEnd: db.n, phases: table });
  }
  console.log(JSON.stringify({ externalApiMeasurements: results }, null, 1));
  fs.rmSync(work, { recursive: true, force: true });
  for (const key of storedKeys) await storageService.remove(key).catch(() => {});
});

// Phase 9.1 (Task 4): the backup worker as its own process (the deployment
// shape), against this synthetic company database plus 40 MiB of stored
// files. Samples the worker (probe) and its pg_dump child (ps). Run with
// PERF_EXTERNAL_WORKER=1 (and PERF_DB_CA as above).
if (process.env.PERF_EXTERNAL_WORKER === "1") test("Phase 9.1 backup worker process resources", { timeout: 1_800_000 }, async () => {
  const { default: assert } = await import("node:assert/strict");
  const { spawn, spawnSync, execFileSync } = await import("node:child_process");
  const crypto = await import("node:crypto");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { storageService } = await import("../../src/shared/storage/storage-service.js");
  const { default: appConfig } = await import("../../src/config/env.js");
  const { generateRecoveryKeyPair } = await import("../../src/modules/backup/backup-crypto.js");
  const backend = path.resolve(import.meta.dirname, "../..");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "esdms-extworker-"));
  const admin = new URL(process.env.DATABASE_URL);
  const pgEnv = { PATH: process.env.PATH, PGHOST: admin.hostname, PGPORT: admin.port, PGUSER: decodeURIComponent(admin.username), PGPASSWORD: decodeURIComponent(admin.password), PGDATABASE: admin.pathname.slice(1) };
  const runtimePassword = crypto.randomBytes(24).toString("base64url");
  assert.equal(spawnSync("psql", ["--no-psqlrc", "--quiet", "--file", path.join(backend, "scripts/provision-db-roles.sql")], { env: { ...pgEnv, ESDMS_RUNTIME_PASSWORD: runtimePassword } }).status, 0);
  const backupPassword = crypto.randomBytes(24).toString("hex");
  await pool.query(`DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'esdms_backup') THEN ALTER ROLE esdms_backup WITH LOGIN PASSWORD '${backupPassword}';
    ELSE CREATE ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS PASSWORD '${backupPassword}'; END IF; END $$`);
  assert.equal(spawnSync("psql", ["--no-psqlrc", "--quiet", "--file", path.join(backend, "scripts/provision-backup-role.sql")], { env: pgEnv }).status, 0);
  const runtimeUrl = new URL(admin); runtimeUrl.username = "esdms_runtime"; runtimeUrl.password = runtimePassword;
  const backupUrl = new URL(admin); backupUrl.username = "esdms_backup"; backupUrl.password = backupPassword;

  // 20 × 2 MiB synthetic private documents (40 MiB), referenced like real ones.
  const type = (await pool.query("INSERT INTO employee_document_types (name, hr_can_view) VALUES ('Synthetic worker load', true) RETURNING id")).rows[0].id;
  const emps = (await pool.query("SELECT id FROM employees WHERE employee_code LIKE 'PERF-%' ORDER BY employee_code LIMIT 20")).rows;
  const storedKeys = [];
  for (const e of emps) {
    const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n% synthetic\n"), crypto.randomBytes(2 * 1024 * 1024 - 22)]);
    const saved = await storageService.save(bytes, { namespace: "workforce", gatePassId: e.id, category: "document", extension: "pdf" });
    await pool.query(`INSERT INTO employee_documents (employee_id, document_type_id, storage_key, mime_type, size_bytes, checksum_sha256, uploaded_by_user_id)
      VALUES ($1,$2,$3,'application/pdf',$4,$5,$6)`, [e.id, type, saved.storageKey, bytes.length, saved.checksumSha256, users.hr]);
    storedKeys.push(saved.storageKey);
  }
  const keys = generateRecoveryKeyPair();
  const destRoot = path.join(work, "destination"); fs.mkdirSync(destRoot);
  await pool.query("INSERT INTO backup_destinations (provider, label, folder) VALUES ('local','Load test','full')");
  const run = (await pool.query("INSERT INTO backup_runs (kind, trigger) VALUES ('FULL','TEST') RETURNING id")).rows[0].id;
  const probe = path.join(work, "worker.jsonl");
  const t0 = Date.now();
  const child = spawn(process.execPath, ["--import", "./test/perf/memory-probe.mjs", "scripts/backup-worker.js"], { cwd: backend, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, NODE_ENV: "production", NODE_OPTIONS: "", HOST: "::ffff:127.0.0.1", DATABASE_URL: runtimeUrl.toString(), BACKUP_DATABASE_URL: backupUrl.toString(),
    FRONTEND_ORIGIN: "https://esdms.example.test", APP_PUBLIC_URL: "https://esdms.example.test", API_PUBLIC_URL: "https://api.esdms.example.test", TRUST_PROXY_HOPS: "1",
    STORAGE_PROVIDER: "local-single-instance-accepted-risk", STORAGE_DIR: path.resolve(backend, appConfig.storageDir),
    BACKUP_RECIPIENT_PUBLIC_KEYS: keys.publicKey, BACKUP_LOCAL_DESTINATION_ROOT: destRoot, BACKUP_WORK_DIR: work, PERF_PROBE_FILE: probe,
    ...(process.env.PERF_DB_CA ? { NODE_EXTRA_CA_CERTS: process.env.PERF_DB_CA } : {}) } });
  let log = ""; child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
  // pg_dump and other children: RSS from ps; temporary disk: size of the work tree.
  let toolPeak = 0; let diskPeak = 0;
  const sampler = setInterval(() => {
    try {
      const rows = execFileSync("ps", ["-A", "-o", "ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/));
      toolPeak = Math.max(toolPeak, rows.filter((r) => Number(r[0]) === child.pid).reduce((a, r) => a + Number(r[1]) * 1024, 0));
      diskPeak = Math.max(diskPeak, Number(execFileSync("du", ["-sk", work], { encoding: "utf8" }).split(/\s+/)[0]) * 1024 - (fs.existsSync(destRoot) ? Number(execFileSync("du", ["-sk", destRoot], { encoding: "utf8" }).split(/\s+/)[0]) * 1024 : 0));
    } catch { /* process ended between samples */ }
  }, 100);
  const code = await new Promise((r) => child.on("exit", r));
  clearInterval(sampler);
  const seconds = (Date.now() - t0) / 1000;
  assert.equal(code, 0, log.slice(-1500));
  const { rows: [r] } = await pool.query("SELECT status, size_bytes, database_bytes, file_count, files_missing FROM backup_runs WHERE id = $1", [run]);
  assert.equal(r.status, "COMPLETED", JSON.stringify(r));
  const samples = fs.readFileSync(probe, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const MB = (b) => Math.round(b / 1048576);
  console.log(JSON.stringify({ backupWorkerMeasurement: {
    employees: EMPLOYEES, seconds: Number(seconds.toFixed(1)), status: r.status, encryptedMB: MB(Number(r.size_bytes)), databaseDumpMB: MB(Number(r.database_bytes)), files: r.file_count, filesMissing: r.files_missing,
    workerPeakRssMB: MB(Math.max(...samples.map((s) => s.rss))), workerPeakHeapMB: MB(Math.max(...samples.map((s) => s.heapUsed))),
    workerPeakHeapTotalPlusExternalMB: MB(Math.max(...samples.map((s) => s.heapTotal + s.external))), childToolsPeakRssMB: MB(toolPeak), tempDiskPeakMB: MB(diskPeak),
    workerPeakPoolConnections: Math.max(...samples.map((s) => s.poolTotal ?? 0)),
  } }, null, 1));
  fs.rmSync(work, { recursive: true, force: true });
  for (const key of storedKeys) await storageService.remove(key).catch(() => {});
});
