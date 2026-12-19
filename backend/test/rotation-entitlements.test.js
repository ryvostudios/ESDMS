import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { addMonths, allocate, balance, lockLedger, planAllocations } from "../src/shared/entitlements/ledger.js";
import { runAccrual, recomputeEmployee } from "../src/modules/rotation/rotation.accrual.js";
import { cyclesFrom, simulate, toVersionRow, parse, versionSchema } from "../src/modules/rotation/rotation.policy.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";

// Synthetic data only. Finalized attendance is seeded on a dedicated
// synthetic site (sessions are unique per site and date), for employees
// created by this suite. Dates are in autumn 2026, before today.
let server, users, tokens, attSite, statusIds = {}, policyId;
const run = Date.now().toString(36);
const today = currentDateInAppTimezone();
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body, isForm: body instanceof FormData });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
const dates = (from, n) => Array.from({ length: n }, (_, i) => { const d = new Date(`${from}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });

async function employee(label, { siteId = users.mainSite, userId = null } = {}) {
  const id = (await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,$2,$3,'2026-01-01',$4,$5) RETURNING id",
    [`ROT-${label}-${run}`, `Rotation ${label}`, siteId, users.hr, userId])).rows[0].id;
  await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2026-01-01',$4)",
    [id, siteId, siteId === users.mainSite ? users.departmentA : null, users.hr]);
  return id;
}

// Finalized facts + their events, exactly as Attendance writes them.
async function finalize(employeeId, days, code = "PRESENT") {
  const ids = [];
  for (const date of days) {
    const session = (await pool.query(
      `INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at) VALUES ($1,$2,'FINALIZED',now())
       ON CONFLICT (site_id, attendance_date) DO UPDATE SET status = 'FINALIZED', finalized_at = now() RETURNING id`, [attSite, date])).rows[0].id;
    const record = (await pool.query(
      "INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, status_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [session, employeeId, date, attSite, statusIds[code]])).rows[0].id;
    await pool.query(
      `INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type, category, credit)
       SELECT $1, $2, $3, 1, 'FINALIZED', category, credit FROM attendance_statuses WHERE id = $4`, [record, employeeId, date, statusIds[code]]);
    ids.push(record);
  }
  return ids;
}

const status = async (id, token = tokens.hr) => (await call(token, "GET", `/employees/${id}/rotation`)).body.data.entitlement;
const enroll = (id, from = "2026-09-01", pid = policyId) => call(tokens.hr, "POST", `/employees/${id}/rotation/enrollment`, { policyId: pid, accrualFrom: from, reason: "Synthetic enrollment" });
const confirmZero = (id) => call(tokens.hr, "POST", `/employees/${id}/rotation/opening-balance`, { lots: [], confirm: true });

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  attSite = (await pool.query("INSERT INTO sites (code, name) VALUES ($1, $2) RETURNING id", [`ROTS-${run}`, `Rotation synthetic ${run}`])).rows[0].id;
  for (const r of (await pool.query("SELECT id, code FROM attendance_statuses")).rows) statusIds[r.code] = r.id;
  tokens = {};
  for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", employee: "employee", admin: "admin" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
  // Small synthetic policy: 3 eligible days → 1 rotation day; 12-month expiry.
  const policy = await call(tokens.hr, "POST", "/rotation-policies", {
    name: `Synthetic 3:1 ${run}`, workDays: 3, offDays: 1,
    version: { effectiveFrom: today, requiredDays: 3, earnedDays: 1, categoryCredits: { PRESENT: 1, HALF_DAY: 0.5, PUBLIC_HOLIDAY: 1 } },
  });
  ok(policy, 201);
  policyId = policy.body.data.id;
  // Version starts today; tests need it in force for autumn 2026 facts, so
  // move the synthetic version back (fixture only — the API refuses this).
  await pool.query("ALTER TABLE rotation_policy_versions DISABLE TRIGGER rotation_policy_versions_append_only");
  await pool.query("UPDATE rotation_policy_versions SET effective_from = '2026-01-01' WHERE policy_id = $1", [policyId]);
  await pool.query("ALTER TABLE rotation_policy_versions ENABLE TRIGGER rotation_policy_versions_append_only");
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await server.close();
  await pool.end();
});

test("pure rules: example policy simulation, half days, leap-day expiry and soonest-expiry-first consumption", () => {
  const row = toVersionRow(parse(versionSchema, { effectiveFrom: "2026-01-01", requiredDays: 26, earnedDays: 4 }));
  assert.deepEqual(simulate(row, { PRESENT: 52 }), { creditedUnits: 5200, cyclesCompleted: 2, earnedUnits: 800, cappedUnits: 0, progressUnits: 0, remainingUnits: 2600 });
  assert.equal(simulate(row, { PRESENT: 25, HALF_DAY: 2 }).cyclesCompleted, 1, "two half days complete the 26th day");
  assert.equal(simulate({ ...row, maxBalanceUnits: 600 }, { PRESENT: 78 }).earnedUnits, 600, "cap applies");
  assert.equal(addMonths("2028-02-29", 12), "2029-02-28");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2026-12-09", 12), "2027-12-09");
  const v = { effective_from: "2026-01-01", required_units: 300, category_credits: { PRESENT: 100, HALF_DAY: 50, ABSENT: 0 } };
  const r = cyclesFrom([["PRESENT"], ["ABSENT"], ["HALF_DAY"], ["PRESENT"], ["HALF_DAY"]].map(([c], i) => ({ attendance_date: `2026-01-0${i + 1}`, category: c })), [v]);
  assert.equal(r.cycles.length, 1);
  assert.equal(r.cycles[0].completedOn, "2026-01-05");
  const plan = planAllocations([
    { id: "late", earned_on: "2026-01-01", expires_on: "2027-03-01", remaining_units: 100 },
    { id: "soon", earned_on: "2026-02-01", expires_on: "2026-12-31", remaining_units: 50 },
    { id: "never", earned_on: "2025-01-01", expires_on: null, remaining_units: 500 },
  ], [{ date: "2026-12-30", units: 100 }, { date: "2026-12-31", units: 100 }]);
  assert.deepEqual(plan.map((p) => [p.lotId, p.date, p.units]), [["soon", "2026-12-30", 50], ["late", "2026-12-30", 50], ["late", "2026-12-31", 50], ["never", "2026-12-31", 50]]);
  assert.throws(() => planAllocations([{ id: "x", earned_on: "2026-01-01", expires_on: "2026-06-01", remaining_units: 100 }], [{ date: "2026-06-01", units: 100 }]), /Not enough valid entitlement for 2026-06-01/,
    "a lot is unusable on its expiry date");
});

test("policies: versioned, never backdated through the API, proportional refused, simulator never touches balances", async () => {
  const backdated = await call(tokens.hr, "POST", `/rotation-policies/${policyId}/versions`, { effectiveFrom: "2026-01-02", requiredDays: 5, earnedDays: 1 });
  assert.equal(backdated.status, 400);
  for (const effectiveFrom of ["2026-13-01", "2026-02-30", "2026-01-00"]) assert.equal((await call(tokens.hr, "POST", `/rotation-policies/${policyId}/versions`, { effectiveFrom, requiredDays: 5, earnedDays: 1 })).status, 400);
  const proportional = await call(tokens.hr, "POST", `/rotation-policies/${policyId}/versions`, { effectiveFrom: today, method: "PROPORTIONAL", requiredDays: 5, earnedDays: 1 });
  assert.equal(proportional.status, 400);
  assert.match(proportional.body.error.message, /Proportional accrual isn't supported/);
  const before = (await pool.query("SELECT count(*)::int AS n FROM entitlement_lots")).rows[0].n;
  const sim = await call(tokens.hr, "POST", "/rotation-policies/simulate", { version: { requiredDays: 26, earnedDays: 4 }, counts: { PRESENT: 30 } });
  ok(sim);
  assert.deepEqual([sim.body.data.cyclesCompleted, sim.body.data.earnedDays, sim.body.data.remainingDays], [1, 4, 22]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_lots")).rows[0].n, before);
  const list = (await call(tokens.hr, "GET", "/rotation-policies")).body.data.find((p) => p.id === policyId);
  assert.equal(list.versions.length, 1);
  assert.equal(list.currentVersion.requiredDays, 3);
  await assert.rejects(pool.query("UPDATE rotation_policy_versions SET required_units = 1 WHERE policy_id = $1", [policyId]), /append-only/);
  const forbidden = await call(tokens.employee, "POST", "/rotation-policies", { name: "x", workDays: 1, offDays: 1 });
  assert.equal(forbidden.status, 403);
});

test("no accrual before a policy and a confirmed opening balance; then completed cycles accrue once, with progress", async () => {
  const login = (await pool.query(
    "INSERT INTO users (email, password_hash, full_name, role_id, site_id) SELECT $1, 'x', 'Rotation Accrual', id, $2 FROM roles WHERE name = 'EMPLOYEE' RETURNING id",
    [`rot-accrual-${run}@test.eset.local`, users.mainSite])).rows[0].id;
  const id = await employee("accrual", { userId: login });
  await finalize(id, dates("2026-09-01", 7));
  assert.equal((await status(id)).setup, "NOT_ENROLLED");
  ok(await enroll(id), 201);
  await runAccrual();
  const pending = await status(id);
  assert.equal(pending.setup, "OPENING_PENDING");
  assert.equal(pending.balance, undefined, "no invented balance before setup is complete");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_lots WHERE employee_id = $1", [id])).rows[0].n, 0);

  ok(await confirmZero(id), 201);
  const active = await status(id);
  assert.equal(active.setup, "ACTIVE");
  assert.equal(active.balance.available, 2, "7 present days at 3:1 → 2 completed cycles");
  assert.deepEqual([active.progress.progressDays, active.progress.remainingDays], [1, 2]);
  const lots = (await pool.query("SELECT earned_on, expires_on, cycle_number FROM entitlement_lots WHERE employee_id = $1 ORDER BY cycle_number", [id])).rows;
  assert.deepEqual(lots, [{ earned_on: "2026-09-03", expires_on: "2027-09-03", cycle_number: 1 }, { earned_on: "2026-09-06", expires_on: "2027-09-06", cycle_number: 2 }]);

  // Duplicate and out-of-order delivery: replaying the feed and an old event changes nothing.
  await runAccrual();
  await pool.query(`INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type, category, credit, created_at)
                    SELECT record_id, employee_id, attendance_date, 99, 'AMENDED', category, credit, now() - interval '3 days' FROM attendance_events WHERE employee_id = $1 LIMIT 1`, [id]);
  await recomputeEmployee(id);
  await runAccrual();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_lots WHERE employee_id = $1 AND reversed_at IS NULL", [id])).rows[0].n, 2);

  // New attendance: each additional cycle is its own lot with its own expiry.
  await finalize(id, dates("2026-09-08", 2));
  await runAccrual();
  const after = (await pool.query("SELECT earned_on, expires_on FROM entitlement_lots WHERE employee_id = $1 ORDER BY earned_on", [id])).rows;
  assert.equal(after.length, 3);
  assert.equal(after[0].expires_on, "2027-09-03", "earning more never moves an existing expiry");
  const notices = (await pool.query("SELECT payload FROM notification_outbox WHERE event_type = 'ROTATION_ENTITLEMENT_EARNED' AND recipient_user_id = $1", [login])).rows;
  assert.equal(notices.length, 3, "one notice per earned entitlement, none duplicated by replays");
});

test("half days, holidays and excluded categories follow the policy's category credits", async () => {
  const id = await employee("credits");
  await finalize(id, ["2026-09-01", "2026-09-02"], "HALF_DAY");
  await finalize(id, ["2026-09-03"], "ABSENT");
  await finalize(id, ["2026-09-04"], "OFF_DUTY");
  await finalize(id, ["2026-09-05"], "PUBLIC_HOLIDAY");
  await finalize(id, ["2026-09-06"], "PRESENT");
  ok(await enroll(id), 201);
  ok(await confirmZero(id), 201);
  const s = await status(id);
  assert.equal(s.progress.creditedDays, 3, "0.5 + 0.5 + 0 + 0 + 1 + 1");
  assert.equal(s.balance.available, 1);
});

test("attendance corrections reverse unused entitlement, or flag used entitlement for HR — never erase it", async () => {
  const id = await employee("correction");
  const records = await finalize(id, dates("2026-09-01", 6));
  ok(await enroll(id), 201);
  ok(await confirmZero(id), 201);
  assert.equal((await status(id)).balance.available, 2);

  // Use cycle 1 (simulating an approved rotation day) so it can't be reversed silently.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockLedger(client, id, "ROTATION");
    await client.query("INSERT INTO entitlement_adjustments (id, employee_id, module, direction, amount_units, effective_date, reason, balance_before_units, balance_after_units) VALUES (gen_random_uuid(), $1, 'ROTATION', 'DEBIT', 100, '2026-09-20', 'fixture use', 200, 100)", [id]);
    const adj = (await client.query("SELECT id FROM entitlement_adjustments WHERE employee_id = $1", [id])).rows[0].id;
    await allocate(client, { employeeId: id, module: "ROTATION", days: [{ date: null, units: 100 }], adjustmentId: adj, today });
    await client.query("COMMIT");
  } finally { client.release(); }

  const ceoStep = await withStepUp(server.baseUrl, tokens.ceo);
  // Day 6 → absent: cycle 2 no longer completes and is unused → reversed.
  const revision = (await pool.query("SELECT revision FROM attendance_records WHERE id = $1", [records[5]])).rows[0].revision;
  ok(await call(ceoStep, "POST", `/attendance/records/${records[5]}/amend`, { statusId: statusIds.ABSENT, reason: "Synthetic correction", revision }));
  await runAccrual();
  let lots = (await pool.query("SELECT cycle_number, reversed_at, needs_reconciliation FROM entitlement_lots WHERE employee_id = $1 ORDER BY cycle_number", [id])).rows;
  assert.ok(lots[1].reversed_at, "unused cycle-2 entitlement reversed");
  assert.equal(lots[0].reversed_at, null);

  // Days 1–3 → absent: cycle 1 is no longer complete, but its day was used → flagged.
  const amend = async (record, code, reason) => {
    const revision = (await pool.query("SELECT revision FROM attendance_records WHERE id = $1", [record])).rows[0].revision;
    ok(await call(ceoStep, "POST", `/attendance/records/${record}/amend`, { statusId: statusIds[code], reason, revision }));
  };
  for (const r of records.slice(0, 3)) await amend(r, "ABSENT", "Synthetic correction");
  await runAccrual();
  lots = (await pool.query("SELECT id, cycle_number, reversed_at, needs_reconciliation FROM entitlement_lots WHERE employee_id = $1 ORDER BY cycle_number", [id])).rows;
  assert.equal(lots[0].reversed_at, null, "used entitlement is never silently erased");
  assert.equal(lots[0].needs_reconciliation, true);
  const s = await status(id);
  assert.equal(s.balance.needsReconciliation, 1);
  assert.equal(s.balance.used, 1);

  // Restoring every day re-earns cycle 2 as a NEW lot (the reversed one stays in history).
  for (const r of [...records.slice(0, 3), records[5]]) await amend(r, "PRESENT", "Synthetic restore");
  await runAccrual();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_lots WHERE employee_id = $1", [id])).rows[0].n, 3);
  const flagged = (await call(tokens.hr, "GET", "/rotation/balances?setup=RECONCILIATION")).body.data.find((r) => r.employeeId === id);
  assert.equal(flagged.reconciliationFlags, 1);
  ok(await call(tokens.hr, "POST", `/rotation/lots/${lots[0].id}/resolve`, { note: "Discussed with employee; kept as goodwill." }));
  assert.equal((await status(id)).balance.needsReconciliation, 0);
});

test("opening balances: explicit dates, expiry enforced without any scheduler, duplicates refused, legacy ledger flagged until confirmed", async () => {
  const id = await employee("opening");
  await pool.query("INSERT INTO employee_rotation_ledger (employee_id, entry_type, days, reason, effective_date, created_by_user_id) VALUES ($1,'CREDIT',5,'pre-V2',  '2026-01-01',$2)", [id, users.hr]);
  ok(await enroll(id), 201);
  let s = await status(id);
  assert.equal(s.legacy.needsReconciliation, true);
  const lots = [
    { days: 2, earnedOn: "2025-01-10", expiresOn: "2026-01-10", source: "HR register", reason: "Carried from paper records" },
    { days: 3.5, earnedOn: "2026-06-01", expiresOn: null, source: "HR register", reason: "Carried from paper records" },
  ];
  const self = await call(tokens.employee, "POST", `/employees/${id}/rotation/opening-balance`, { lots, confirm: true });
  assert.equal(self.status, 403);
  ok(await call(tokens.hr, "POST", `/employees/${id}/rotation/opening-balance`, { lots, confirm: true }), 201);
  s = await status(id);
  assert.equal(s.legacy.needsReconciliation, false);
  assert.deepEqual([s.balance.available, s.balance.expired, s.balance.earned], [3.5, 2, 5.5], "expired lot excluded from available although no job ran");
  const again = await call(tokens.hr, "POST", `/employees/${id}/rotation/opening-balance`, { lots, confirm: true });
  assert.equal(again.status, 409, "confirmed once; later corrections are adjustments");

  // Audited adjustments: reason required, recorded before/after, never negative, concurrent debits can't overspend.
  const noReason = await call(tokens.hr, "POST", `/employees/${id}/rotation/adjust`, { days: -1, reason: "", effectiveDate: today });
  assert.equal(noReason.status, 400);
  const debit = await call(tokens.hr, "POST", `/employees/${id}/rotation/adjust`, { days: -1, reason: "Correction of import", effectiveDate: today });
  ok(debit, 201);
  assert.deepEqual([debit.body.data.balanceBeforeDays, debit.body.data.balanceAfterDays], [3.5, 2.5]);
  const [a, b] = await Promise.all([1.5, 1.5].map((n) => call(tokens.hr, "POST", `/employees/${id}/rotation/adjust`, { days: -n, reason: "Concurrent deduction", effectiveDate: today })));
  assert.deepEqual([a.status, b.status].sort(), [201, 409], "the same entitlement can't be spent twice");
  assert.equal((await status(id)).balance.available, 1);
  const negative = await call(tokens.hr, "POST", `/employees/${id}/rotation/adjust`, { days: -5, reason: "Too much", effectiveDate: today });
  assert.equal(negative.status, 409);
  const ledger = (await call(tokens.hr, "GET", `/employees/${id}/rotation/ledger`)).body.data;
  assert.equal(ledger.adjustments.length, 2);
  assert.ok(ledger.adjustments.every((x) => x.reason && x.actorName));
});

test("cap: a cycle completed at the maximum balance is recorded with zero credit and never granted later", async () => {
  const capped = await call(tokens.hr, "POST", "/rotation-policies", { name: `Capped ${run}`, workDays: 2, offDays: 1,
    version: { effectiveFrom: today, requiredDays: 2, earnedDays: 1, maxBalanceDays: 1 } });
  ok(capped, 201);
  await pool.query("ALTER TABLE rotation_policy_versions DISABLE TRIGGER rotation_policy_versions_append_only");
  await pool.query("UPDATE rotation_policy_versions SET effective_from = '2026-01-01' WHERE policy_id = $1", [capped.body.data.id]);
  await pool.query("ALTER TABLE rotation_policy_versions ENABLE TRIGGER rotation_policy_versions_append_only");
  const id = await employee("cap");
  await finalize(id, dates("2026-09-01", 4));
  ok(await enroll(id, "2026-09-01", capped.body.data.id), 201);
  ok(await confirmZero(id), 201);
  const lots = (await pool.query("SELECT cycle_number, amount_units FROM entitlement_lots WHERE employee_id = $1 ORDER BY cycle_number", [id])).rows;
  assert.deepEqual(lots, [{ cycle_number: 1, amount_units: 100 }, { cycle_number: 2, amount_units: 0 }]);
  await recomputeEmployee(id);
  assert.equal((await status(id)).balance.available, 1);
});

test("Attendance unavailable: accrual pauses, events stay pending, earned entitlement untouched; re-enabling reconciles", async () => {
  const id = await employee("paused");
  await finalize(id, dates("2026-09-01", 3));
  ok(await enroll(id), 201);
  ok(await confirmZero(id), 201);
  assert.equal((await status(id)).balance.available, 1);
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('attendance', NULL, 'DISABLED', 'synthetic test')");
  try {
    await finalize(id, dates("2026-09-04", 3));
    const result = await runAccrual();
    assert.ok(result.pending >= 1);
    const s = await status(id);
    assert.equal(s.accrual.state, "PAUSED_ATTENDANCE_UNAVAILABLE");
    assert.equal(s.balance.available, 1, "earned entitlement preserved");
    const manual = await call(tokens.hr, "POST", `/employees/${id}/rotation/accrual/run`);
    assert.equal(manual.status, 409);
    assert.ok((await pool.query("SELECT pending_subjects FROM module_event_cursors WHERE consumer = 'rotation.attendance'")).rows[0].pending_subjects.includes(id));
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'attendance'");
  }
  await runAccrual();
  assert.equal((await status(id)).balance.available, 2, "pending events reconciled once Attendance is back");
  assert.equal((await pool.query("SELECT cardinality(pending_subjects) AS n FROM module_event_cursors WHERE consumer = 'rotation.attendance'")).rows[0].n, 0);
});

test("Rotation disabled: its API is unavailable but Leave and Attendance keep working; data intact on re-enable", async () => {
  const id = await employee("disabled");
  ok(await enroll(id), 201);
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('rotation', NULL, 'DISABLED', 'synthetic test')");
  try {
    assert.equal((await call(tokens.hr, "GET", `/employees/${id}/rotation`)).status, 503);
    ok(await call(tokens.hr, "GET", "/leave-types"));
    ok(await call(tokens.hr, "GET", `/attendance/statuses`));
    assert.deepEqual(await runAccrual(), { skipped: "rotation unavailable" });
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'rotation'");
  }
  assert.equal((await status(id)).setup, "OPENING_PENDING");
});

test("scope and confidentiality: employees see only their own; other sites hidden; IT can't delegate rotation data access", async () => {
  const id = await employee("scope");
  assert.equal((await call(tokens.employee, "GET", `/employees/${id}/rotation`)).status, 403);
  const other = await employee("other-site", { siteId: users.otherSite });
  assert.equal((await call(tokens.hr, "GET", `/employees/${other}/rotation`)).status, 404, "HR is limited to their site");
  ok(await call(tokens.ceo, "GET", `/employees/${other}/rotation`));
  const { isConfidentialDataPermission } = await import("../src/modules/users/users.authorization.js");
  for (const code of ["rotation.view", "rotation.adjust", "rotation.export", "leave.view", "leave.approve", "leave.review"]) assert.ok(isConfidentialDataPermission(code), code);
  for (const code of ["rotation.self.view", "leave.self.create", "rotation.manage"]) assert.ok(!isConfidentialDataPermission(code), code);
});

test("opening import: preview validates rows and duplicates, apply is atomic and audited", async () => {
  const a = await employee("import-a");
  const b = await employee("import-b");
  ok(await enroll(a), 201);
  ok(await enroll(b), 201);
  const code = async (id) => (await pool.query("SELECT employee_code FROM employees WHERE id = $1", [id])).rows[0].employee_code;
  const book = async (rows) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Opening balances");
    ws.addRow(["Employee ID", "Category", "Days", "Earned on", "Expires on", "Source", "Reason"]);
    for (const r of rows) ws.addRow(r);
    return Buffer.from(await wb.xlsx.writeBuffer());
  };
  const upload = async (buffer, mode) => {
    const form = new FormData();
    form.append("file", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "o.xlsx");
    return call(tokens.hr, "POST", `/rotation/opening-balances/import?mode=${mode}`, form).then((r) => r);
  };
  const bad = await book([
    [await code(a), "Rotation", 2, "2026-05-01", "2027-05-01", "Register", "Imported"],
    [await code(a), "Rotation", 2, "2026-05-01", "2027-05-01", "Register", "Imported"],
    ["NOPE", "", 1, "2026-05-01", "", "Register", "Imported"],
    [await code(b), "", 1, "not a date", "", "=HYPERLINK(\"x\")", "Imported"],
  ]);
  const preview = await upload(bad, "preview");
  ok(preview);
  assert.equal(preview.body.data.valid, false);
  assert.deepEqual(preview.body.data.rows.map((r) => r.errors.length > 0), [true, true, true, true]);
  const refused = await upload(bad, "apply");
  assert.equal(refused.status, 400);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_lots WHERE employee_id = ANY($1)", [[a, b]])).rows[0].n, 0, "nothing partially applied");
  const good = await book([[await code(a), "Rotation", 2, "2026-05-01", "2027-05-01", "Register", "Imported"], [await code(b), "", 0, "2026-05-01", "", "Register", "Starts with nothing"]]);
  ok(await upload(good, "preview"));
  const applied = await upload(good, "apply");
  ok(applied);
  assert.equal((await status(a)).balance.available, 2);
  assert.equal((await status(b)).setup, "ACTIVE", "an explicit zero confirms the opening balance");
});

test("rotation reports: authorized export only, own history for employees, audited, formula-safe", async () => {
  const id = await employee("report");
  ok(await enroll(id), 201);
  ok(await call(tokens.hr, "POST", `/employees/${id}/rotation/opening-balance`, { lots: [{ days: 1, earnedOn: "2026-05-01", expiresOn: null, source: "=cmd|' /C calc'!A0", reason: "Synthetic" }], confirm: true }), 201);
  const download = async (token, path) => {
    const r = await fetch(`${server.baseUrl}/api/v1/rotation/reports/${path}`, { headers: { Cookie: token, Origin: "http://localhost:5173" } });
    return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()) };
  };
  const opening = await download(tokens.hr, "opening?from=2026-01-01");
  assert.equal(opening.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(opening.buffer);
  const cells = [];
  wb.worksheets[0].eachRow((row) => row.eachCell((c) => cells.push(c.value)));
  assert.ok(cells.some((v) => typeof v === "string" && v.startsWith("'=cmd")), "formula neutralised");
  assert.ok(!cells.some((v) => v && typeof v === "object" && "formula" in v));
  for (const key of ["balances", "accrual", "consumption", "expiring", "expired"]) assert.equal((await download(tokens.hr, `${key}?from=2026-01-01`)).status, 200, key);
  assert.equal((await download(tokens.employee, "balances")).status, 403);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'WORKFORCE_EXPORT_GENERATED' AND metadata->>'module' = 'rotation'")).rows[0].n >= 6, true);
});


test("approaching eligibility is an audited policy display setting with optimistic locking and shared report classification", async () => {
  const policy = (await call(tokens.hr, "GET", "/rotation-policies")).body.data.find(p => p.id === policyId);
  assert.equal(policy.approaching_percent, 25);
  const change = { approachingPercent: 40, settingsRevision: policy.settings_revision };
  assert.equal((await call(tokens.employee, "PATCH", `/rotation-policies/${policyId}`, change)).status, 403);
  for (const percent of [0, 101, 25.5, "30"]) assert.equal((await call(tokens.hr, "PATCH", `/rotation-policies/${policyId}`, { ...change, approachingPercent: percent })).status, 400);
  const changed = await call(tokens.hr, "PATCH", `/rotation-policies/${policyId}`, change);
  ok(changed);
  assert.equal((await call(tokens.hr, "PATCH", `/rotation-policies/${policyId}`, change)).status, 409);
  const history = await call(tokens.hr, "GET", `/rotation-policies/${policyId}/threshold-history`);
  ok(history);
  assert.equal(Number(history.body.data[0].before), 25);
  assert.equal(Number(history.body.data[0].after), 40);
  const id = await employee("threshold");
  ok(await enroll(id), 201); ok(await confirmZero(id), 201);
  await finalize(id, ["2026-11-20", "2026-11-21"]);
  await recomputeEmployee(id);
  const { rotationSummary } = await import("../src/modules/rotation/rotation.read-model.js");
  const summary = async () => (await rotationSummary([id], today, today))[0];
  assert.equal((await summary()).approaching_eligibility, true, "1 of 3 eligible days remaining is within 40%");
  const balanceBefore = await status(id);
  ok(await call(tokens.hr, "PATCH", `/rotation-policies/${policyId}`, { approachingPercent: 25, settingsRevision: changed.body.data.settings_revision }));
  assert.equal((await summary()).approaching_eligibility, false);
  assert.deepEqual((await status(id)).balance, balanceBefore.balance, "display settings cannot change entitlement");
  const report = await fetch(`${server.baseUrl}/api/v1/rotation/reports/balances`, { headers: { Cookie: tokens.hr } });
  assert.equal(report.status, 200);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(Buffer.from(await report.arrayBuffer()));
  assert.ok(workbook.worksheets.some(s => JSON.stringify(s.model).includes("Close threshold (%)")));
});


test("accrual advances past a full event page sharing a microsecond timestamp", async () => {
  const id = await employee("microsecond-feed");
  const [record] = await finalize(id, ["2026-08-01"]);
  // Real bulk finalization uses one transaction timestamp for thousands of events.
  // Distinct revisions keep this synthetic append-only fixture valid.
  await pool.query(`INSERT INTO attendance_events
    (record_id, employee_id, attendance_date, record_revision, event_type, category, credit, created_at)
    SELECT $1, $2, '2026-08-01', g, 'AMENDED', 'PRESENT', 1,
      date_trunc('second', now()) + interval '1.123456 seconds'
    FROM generate_series(2, 2002) g`, [record, id]);
  const { eventsAfter } = await import("../src/modules/attendance/attendance.read-model.js");
  const first = await eventsAfter(null, 2000);
  assert.equal(first.length, 2000);
  const last = first.at(-1);
  const next = await eventsAfter({ createdAt: last.cursor_created_at, id: last.id }, 2000);
  assert.ok(next.length > 0);
  assert.ok(!next.some(e => first.some(prior => prior.id === e.id)), "pages must not repeat events");
  const result = await runAccrual();
  assert.equal(typeof result.processed, "number");
  const cursor = (await pool.query("SELECT cursor_created_at::text AS stamp FROM module_event_cursors WHERE consumer = 'rotation.attendance'")).rows[0];
  assert.ok(cursor.stamp.includes(".123456"), "durable cursor retains microseconds");
});
