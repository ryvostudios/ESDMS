import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";
import { addDays, balance } from "../src/shared/entitlements/ledger.js";
import { recomputeEmployee, runAccrual } from "../src/modules/rotation/rotation.accrual.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";

// Phase 5 follow-up: the Phase 4 accounting lifecycle end to end, through
// the real API. Synthetic data only; dates relative to today.
let server, users, tokens = {}, emp = {}, typeId, attSite;
const run = Date.now().toString(36);
const today = currentDateInAppTimezone();
const D = (n) => addDays(today, n);
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
const leaveBalance = (id) => balance(pool, { employeeId: id, module: "LEAVE", leaveTypeId: typeId, today });

async function person(key) {
  const email = `life-${key}-${run}@test.eset.local`;
  const userId = (await pool.query(
    "INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,$3,(SELECT id FROM roles WHERE name='EMPLOYEE'),$4) RETURNING id",
    [email, await argon2.hash(TEST_PASSWORD), `Life ${key}`, users.mainSite])).rows[0].id;
  emp[key] = (await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,$2,$3,'2025-01-01',$4,$5) RETURNING id",
    [`LIFE-${key}-${run}`, `Life ${key}`, users.mainSite, users.hr, userId])).rows[0].id;
  await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2025-01-01',$4)",
    [emp[key], users.mainSite, users.departmentA, users.hr]);
  tokens[key] = await authHeader(server.baseUrl, email);
}

const submit = (key, startDate, endDate, extra = {}) => call(tokens[key], "POST", "/me/leave", { leaveTypeId: typeId, startDate, endDate, ...extra });
const opening = (key, lots) => call(tokens.hr, "POST", `/employees/${emp[key]}/leave/opening-balance`, { leaveTypeId: typeId, lots });
const lot = (days, expiresOn = null) => ({ days, earnedOn: "2026-01-01", expiresOn, source: "Synthetic register", reason: "Synthetic opening" });

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  tokens.hr = await authHeader(server.baseUrl, "hr@test.eset.local");
  for (const k of ["reserve", "amend", "late", "expiry", "policy"]) await person(k);
  const t = await call(tokens.hr, "POST", "/leave-types", { name: `Synthetic Lifecycle ${run}`, version: { effectiveFrom: today, metered: true, annualAllowanceDays: 0, expiryMonths: 12 } });
  ok(t, 201);
  typeId = t.body.data.id;
  await pool.query("ALTER TABLE leave_type_versions DISABLE TRIGGER USER");
  await pool.query("UPDATE leave_type_versions SET effective_from = '2026-01-01' WHERE leave_type_id = $1", [typeId]);
  await pool.query("ALTER TABLE leave_type_versions ENABLE TRIGGER USER");
  attSite = (await pool.query("INSERT INTO sites (code, name) VALUES ($1,$2) RETURNING id", [`LIFE-${run}`, `Lifecycle synthetic ${run}`])).rows[0].id;
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await server.close();
  await pool.end();
});

test("approved future days are reserved, then count as used once their date passes — no scheduler needed", async () => {
  ok(await opening("reserve", [lot(10)]), 201);
  const r = await submit("reserve", D(10), D(11));
  ok(r, 201);
  let b = await leaveBalance(emp.reserve);
  assert.deepEqual([b.available, b.reserved, b.used], [1000, 0, 0], "pending demand never deducts");
  ok(await call(tokens.hr, "POST", `/leave/requests/${r.body.data.id}/approve`, {}));
  b = await leaveBalance(emp.reserve);
  assert.deepEqual([b.available, b.reserved, b.used], [800, 200, 0]);
  const later = await balance(pool, { employeeId: emp.reserve, module: "LEAVE", leaveTypeId: typeId, today: D(12) });
  assert.deepEqual([later.available, later.reserved, later.used], [800, 0, 200], "after the dates pass, the reservation is consumption");

  // Cancelling a wholly-future approved absence gives back exactly what it reserved.
  ok(await call(tokens.reserve, "POST", `/me/leave/${r.body.data.id}/request-cancellation`, { reason: "Plans changed" }));
  const c = await call(tokens.hr, "POST", `/leave/requests/${r.body.data.id}/cancellation`, { approve: true });
  ok(c);
  assert.equal(c.body.data.releasedDays, 2);
  b = await leaveBalance(emp.reserve);
  assert.deepEqual([b.available, b.reserved, b.used], [1000, 0, 0]);
});

test("an amendment replaces the original without double deduction; a change can't be approved after the original started", async () => {
  ok(await opening("amend", [lot(10)]), 201);
  const original = (await submit("amend", D(20), D(21))).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${original}/approve`, {}));
  const change = (await submit("amend", D(30), D(32), { amendsRequestId: original })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${change}/approve`, {}));
  const b = await leaveBalance(emp.amend);
  assert.deepEqual([b.reserved, b.available], [300, 700], "only the change's 3 days are booked");

  const late = (await submit("amend", D(40), D(41))).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${late}/approve`, {}));
  const lateChange = (await submit("amend", D(40), D(43), { amendsRequestId: late })).body.data.id;
  // The original starts before HR gets to the change (fixture moves its dates into the past).
  await pool.query("UPDATE leave_requests SET start_date = $2, end_date = $3 WHERE id = $1", [late, D(-1), D(0)]);
  const refused = await call(tokens.hr, "POST", `/leave/requests/${lateChange}/approve`, {});
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /already started/);
});

test("a request spanning an entitlement's expiry: days after expiry need other valid entitlement; soonest-expiring is used first", async () => {
  ok(await opening("expiry", [lot(2, D(52))]), 201);
  const r = await submit("expiry", D(50), D(53));
  assert.equal(r.status, 409, "submission already shows it can't be covered");
  assert.match(r.body.error.message, new RegExp(`Insufficient balance.*${D(52)}`));
  ok(await opening("expiry", [lot(5)]), 201);
  const ok2 = await submit("expiry", D(50), D(53));
  ok(ok2, 201);
  ok(await call(tokens.hr, "POST", `/leave/requests/${ok2.body.data.id}/approve`, {}));
  const used = (await pool.query(
    "SELECT a.absence_date, l.expires_on FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id WHERE a.request_id = $1 ORDER BY a.absence_date", [ok2.body.data.id])).rows;
  assert.deepEqual(used.map((u) => u.expires_on), [D(52), D(52), null, null]);
});

test("rotation policy change keeps earned entitlement and its dates; paused accrual shows no misleading progress", async () => {
  const statusIds = Object.fromEntries((await pool.query("SELECT code, id FROM attendance_statuses")).rows.map((r) => [r.code, r.id]));
  for (let i = 0; i < 4; i += 1) {
    const date = addDays("2026-09-01", i);
    const s = (await pool.query(`INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at) VALUES ($1,$2,'FINALIZED',now())
      ON CONFLICT (site_id, attendance_date) DO UPDATE SET status = 'FINALIZED' RETURNING id`, [attSite, date])).rows[0].id;
    const rec = (await pool.query("INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, status_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [s, emp.policy, date, attSite, statusIds.PRESENT])).rows[0].id;
    await pool.query("INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type, category, credit) VALUES ($1,$2,$3,1,'FINALIZED','PRESENT',1)", [rec, emp.policy, date]);
  }
  const make = async (name, required) => {
    const p = await call(tokens.hr, "POST", "/rotation-policies", { name: `${name} ${run}`, workDays: 2, offDays: 1, version: { effectiveFrom: today, requiredDays: required, earnedDays: 1 } });
    ok(p, 201);
    await pool.query("ALTER TABLE rotation_policy_versions DISABLE TRIGGER USER");
    await pool.query("UPDATE rotation_policy_versions SET effective_from = '2026-01-01' WHERE policy_id = $1", [p.body.data.id]);
    await pool.query("ALTER TABLE rotation_policy_versions ENABLE TRIGGER USER");
    return p.body.data.id;
  };
  const a = await make("Lifecycle A", 2);
  const b = await make("Lifecycle B", 3);
  ok(await call(tokens.hr, "POST", `/employees/${emp.policy}/rotation/enrollment`, { policyId: a, accrualFrom: "2026-09-01", reason: "Synthetic" }), 201);
  ok(await call(tokens.hr, "POST", `/employees/${emp.policy}/rotation/opening-balance`, { lots: [], confirm: true }), 201);
  const before = (await pool.query("SELECT id, earned_on, expires_on, amount_units FROM entitlement_lots WHERE employee_id = $1 ORDER BY earned_on", [emp.policy])).rows;
  assert.equal(before.length, 2, "4 present days under 2:1");

  // A new version of A (future) and a switch to policy B: history stays as earned.
  ok(await call(tokens.hr, "POST", `/rotation-policies/${a}/versions`, { effectiveFrom: D(30), requiredDays: 10, earnedDays: 1 }), 201);
  const backdated = await call(tokens.hr, "POST", `/employees/${emp.policy}/rotation/enrollment`, { policyId: b, accrualFrom: "2026-09-03", reason: "Moved to policy B" });
  assert.equal(backdated.status, 400, "a backdated switch would reinterpret credited attendance");
  ok(await call(tokens.hr, "POST", `/employees/${emp.policy}/rotation/enrollment`, { policyId: b, accrualFrom: today, reason: "Moved to policy B" }), 201);
  await recomputeEmployee(emp.policy);
  await runAccrual();
  const afterLots = (await pool.query("SELECT id, earned_on, expires_on, amount_units, reversed_at FROM entitlement_lots WHERE employee_id = $1 ORDER BY earned_on", [emp.policy])).rows;
  assert.deepEqual(afterLots.slice(0, 2).map(({ reversed_at: _r, ...l }) => l), before);
  assert.ok(afterLots.every((l) => l.reversed_at === null), "nothing earned earlier is reversed by the change");
  const status = (await call(tokens.hr, "GET", `/employees/${emp.policy}/rotation`)).body.data.entitlement;
  assert.equal(status.enrollment.policyName, `Lifecycle B ${run}`);
  assert.equal(status.balance.available, 2);

  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('attendance', NULL, 'DISABLED', 'synthetic')");
  try {
    const paused = (await call(tokens.hr, "GET", `/employees/${emp.policy}/rotation`)).body.data.entitlement;
    assert.equal(paused.accrual.state, "PAUSED_ATTENDANCE_UNAVAILABLE");
    assert.equal(paused.progress, null, "no progress computed from attendance that hasn't been credited");
    assert.equal(paused.balance.available, 2, "earned balance still shown");
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'attendance'");
  }
});
