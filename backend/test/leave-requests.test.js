import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import ExcelJS from "exceljs";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";
import { addDays } from "../src/shared/entitlements/ledger.js";
import { runLeaveReminders } from "../src/modules/leave/leave.jobs.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";

// Synthetic data only. Leave category names start with "Synthetic" so the
// legacy suite's "first leave type" stays an unconfigured (unmetered) one.
// Rule versions are moved back to 2026-01-01 as a fixture (the API refuses
// backdating) so requests around today use them.
let server, users, tokens = {}, emp = {}, types = {};
const run = Date.now().toString(36);
const today = currentDateInAppTimezone();
const D = (n) => addDays(today, n);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b30000000049454e44ae426082", "hex");
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body, isForm: body instanceof FormData });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));

async function makeUser(key, role, { siteId = users.mainSite, grants = [], denies = [], departmentId = null, active = true } = {}) {
  const email = `leave-${key}-${run}@test.eset.local`;
  const id = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id, department_id, is_active)
     VALUES ($1,$2,$3,(SELECT id FROM roles WHERE name = $4),$5,$6,$7) RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), `Leave ${key}`, role, siteId, departmentId, active])).rows[0].id;
  for (const [effect, codes] of [["GRANT", grants], ["DENY", denies]]) {
    for (const code of codes) {
      await pool.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason)
                        SELECT $1, id, $2, $3, 'leave test' FROM permissions WHERE code = $4`, [id, effect, users.ceo, code]);
    }
  }
  users[key] = id;
  if (active) tokens[key] = await authHeader(server.baseUrl, email);
  return id;
}

async function makeEmployee(key, userId, { siteId = users.mainSite, departmentId = users.departmentA } = {}) {
  const id = (await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,$2,$3,'2025-03-01',$4,$5) RETURNING id",
    [`LV-${key}-${run}`, `Leave ${key}`, siteId, users.hr, userId])).rows[0].id;
  await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2025-03-01',$4)",
    [id, siteId, departmentId, users.hr]);
  emp[key] = id;
  return id;
}

async function backdate(table, column, id) {
  await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  await pool.query(`UPDATE ${table} SET effective_from = '2026-01-01' WHERE ${column} = $1`, [id]);
  await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
}

async function makeType(name, version) {
  const r = await call(tokens.hr, "POST", "/leave-types", { name: `Synthetic ${name} ${run}`, version: { effectiveFrom: today, ...version } });
  ok(r, 201);
  await backdate("leave_type_versions", "leave_type_id", r.body.data.id);
  return r.body.data.id;
}

const submit = (token, body) => call(token, "POST", "/me/leave", body);
const balanceOf = async (token, typeId) => (await call(token, "GET", "/me/leave/balances")).body.data.find((b) => b.leaveTypeId === typeId);
const outbox = async (event, userId, entityId) => (await pool.query(
  "SELECT payload FROM notification_outbox WHERE event_type = $1 AND recipient_user_id = $2 AND ($3::uuid IS NULL OR entity_id = $3)", [event, userId, entityId ?? null])).rows;

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", employee: "employee" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
  await makeUser("alice", "EMPLOYEE");
  await makeUser("bob", "EMPLOYEE", { departmentId: users.departmentB });
  await makeUser("hrself", "HR");
  await makeUser("um2", "UPPER_MANAGEMENT");
  await makeUser("umOther", "UPPER_MANAGEMENT", { siteId: users.otherSite });
  await makeUser("umOff", "UPPER_MANAGEMENT", { active: false });
  await makeUser("plain", "EMPLOYEE");
  await makeUser("deptReviewer", "EMPLOYEE", { grants: ["leave.review_department", "employees.view"], departmentId: users.departmentA });
  await makeUser("deniedHr", "HR", { denies: ["leave.approve"] });
  await makeUser("otherSiteWorker", "EMPLOYEE", { siteId: users.otherSite });
  await makeEmployee("alice", users.alice);
  await makeEmployee("bob", users.bob, { departmentId: users.departmentB });
  await makeEmployee("hrself", users.hrself);
  await makeEmployee("other", users.otherSiteWorker, { siteId: users.otherSite, departmentId: null });

  types.annual = await makeType("Annual", { metered: true, annualAllowanceDays: 10, dayCounting: "WORKING", weeklyOffDays: [5], excludePublicHolidays: true,
    halfDayAllowed: true, requiresReason: true, expiryMonths: 24 });
  types.unpaid = await makeType("Unpaid", { metered: false, paid: false });
  types.medical = await makeType("Medical", { metered: true, annualAllowanceDays: 5, requiresDocument: true, expiryMonths: 24 });
  for (const typeId of [types.annual, types.medical]) {
    ok(await call(tokens.hr, "POST", "/leave/allocations/apply", { leaveTypeId: typeId, periodDate: today, employeeIds: [emp.alice, emp.bob, emp.hrself] }));
  }
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await server.close();
  await pool.end();
});

test("categories: versioned rules, no backdating, idempotent allocation preview/apply, nothing invented for unconfigured categories", async () => {
  const backdated = await call(tokens.hr, "POST", `/leave-types/${types.annual}/versions`, { effectiveFrom: "2026-02-01", metered: true, annualAllowanceDays: 12 });
  assert.equal(backdated.status, 400);
  const noAllowance = await call(tokens.hr, "POST", `/leave-types/${types.annual}/versions`, { effectiveFrom: D(30), metered: true });
  assert.equal(noAllowance.status, 400, "limited categories need an explicit allowance");
  const again = await call(tokens.hr, "POST", "/leave/allocations/preview", { leaveTypeId: types.annual, periodDate: today, employeeIds: [emp.alice] });
  ok(again);
  assert.equal(again.body.data.rows[0].status, "ALREADY_ALLOCATED");
  ok(await call(tokens.hr, "POST", "/leave/allocations/apply", { leaveTypeId: types.annual, periodDate: today, employeeIds: [emp.alice] }));
  const b = await balanceOf(tokens.alice, types.annual);
  assert.deepEqual([b.setup, b.availableDays, b.earnedDays], ["ACTIVE", 10, 10], "allocated once");
  const legacy = (await pool.query("INSERT INTO leave_types (name) VALUES ($1) RETURNING id", [`Unconfigured ${run}`])).rows[0].id;
  const unconfigured = await balanceOf(tokens.alice, legacy);
  assert.equal(unconfigured.setup, "NOT_CONFIGURED");
  assert.equal(unconfigured.availableDays, undefined, "no invented balance");
  const self = await call(tokens.hrself, "POST", "/leave/allocations/preview", { leaveTypeId: types.annual, periodDate: today, employeeIds: [emp.hrself] });
  assert.equal(self.body.data.rows[0].status, "SKIPPED", "HR can't allocate to themselves");
  assert.equal((await call(tokens.alice, "POST", "/leave/allocations/apply", { leaveTypeId: types.annual, periodDate: today })).status, 403);
});

test("submission: working-day duration, required reason and document, coverage check, HR notified without the reason", async () => {
  // Find a Mon–Thu stretch and put a site holiday on the second day.
  let start = D(14);
  while (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) start = addDays(start, 1);
  await pool.query("INSERT INTO public_holidays (holiday_date, name, site_id) VALUES ($1, 'Synthetic holiday', $2) ON CONFLICT DO NOTHING", [addDays(start, 1), users.mainSite]);
  const end = addDays(start, 4); // Mon..Fri; Fri is a weekly off day
  const preview = await call(tokens.alice, "POST", "/me/leave/preview", { leaveTypeId: types.annual, startDate: start, endDate: end });
  ok(preview);
  assert.equal(preview.body.data.durationDays, 3, "Mon–Fri minus holiday and Friday");
  assert.equal(preview.body.data.projectedRemainingDays, 7);
  assert.equal((await submit(tokens.alice, { leaveTypeId: types.annual, startDate: start, endDate: end })).status, 400, "reason required");
  const tooMuch = await submit(tokens.alice, { leaveTypeId: types.annual, startDate: D(40), endDate: D(80), reason: "Long trip" });
  assert.equal(tooMuch.status, 409);
  assert.match(tooMuch.body.error.message, /Insufficient balance/);
  assert.equal((await submit(tokens.alice, { leaveTypeId: types.medical, startDate: D(3), endDate: D(3) })).status, 400, "document required");
  const r = await submit(tokens.alice, { leaveTypeId: types.annual, startDate: start, endDate: end, reason: "Private medical detail" });
  ok(r, 201);
  assert.equal(r.body.data.durationDays, 3);
  const notices = await outbox("LEAVE_REQUEST_SUBMITTED", users.hr, r.body.data.id);
  assert.equal(notices.length, 1, "HR reviewers notified");
  assert.ok(!JSON.stringify(notices[0].payload).includes("Private"), "no reason in notification previews");
  assert.equal((await outbox("LEAVE_REQUEST_SUBMITTED", users.alice, r.body.data.id)).length, 0);
  const half = await submit(tokens.alice, { leaveTypeId: types.annual, startDate: D(60), endDate: D(61), halfDay: true, reason: "x" });
  assert.equal(half.status, 400, "a half day is a single date");
});

test("approval reserves entitlement per day; duplicate and concurrent decisions can't both succeed; optional reasons", async () => {
  // Both requests must include a chargeable day regardless of the run date.
  let start = D(20);
  while (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) start = addDays(start, 1);
  const first = await submit(tokens.bob, { leaveTypeId: types.annual, startDate: start, endDate: addDays(start, 2), reason: "Trip" });
  const second = await submit(tokens.bob, { leaveTypeId: types.annual, startDate: addDays(start, 1), endDate: addDays(start, 1), reason: "Overlap" });
  ok(first, 201);
  ok(second, 201);
  const a = first.body.data.id;
  const b = second.body.data.id;
  const [ra, rb] = await Promise.all([call(tokens.hr, "POST", `/leave/requests/${a}/approve`, {}), call(tokens.ceo, "POST", `/leave/requests/${b}/approve`, {})]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409], "overlapping approvals: only one wins");
  const winner = ra.status === 200 ? a : b;
  const [d1, d2] = await Promise.all([call(tokens.hr, "POST", `/leave/requests/${winner}/approve`, {}), call(tokens.ceo, "POST", `/leave/requests/${winner}/reject`, {})]);
  assert.deepEqual([d1.status, d2.status], [409, 409], "already decided");
  const bal = await balanceOf(tokens.bob, types.annual);
  assert.equal(bal.reservedDays + bal.availableDays, 10);
  assert.ok(bal.reservedDays > 0);
  const allocations = (await pool.query("SELECT count(*)::int AS n FROM entitlement_allocations WHERE request_id = $1 AND state = 'ACTIVE'", [winner])).rows[0].n;
  assert.ok(allocations >= 1, "one allocation per chargeable day");
  const loser = winner === a ? b : a;
  const reject = await call(tokens.hr, "POST", `/leave/requests/${loser}/reject`, {});
  ok(reject);
  assert.equal((await outbox("LEAVE_REJECTED", users.bob, loser)).length, 1);
  const withReason = (await submit(tokens.bob, { leaveTypeId: types.unpaid, startDate: D(90), endDate: D(90) })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${withReason}/approve`, { reason: "Enjoy", internalNote: "Cover arranged" }));
  const detail = (await call(tokens.bob, "GET", `/leave/requests/${withReason}`)).body.data;
  assert.equal(detail.decisionReason, "Enjoy");
  assert.ok(!detail.messages.some((m) => m.internal || m.body === "Cover arranged"), "internal notes never reach the employee");
});

test("two requests that together exceed the balance can't both be approved", async () => {
  const one = (await submit(tokens.hrself, { leaveTypeId: types.medical, startDate: D(30), endDate: D(32), reason: "x", }));
  assert.equal(one.status, 400, "document required for medical");
  const form = (body) => {
    const f = new FormData();
    f.append("data", JSON.stringify(body));
    f.append("file", new Blob([PNG], { type: "image/png" }), "note.png");
    return f;
  };
  const r1 = await call(tokens.hrself, "POST", "/me/leave", form({ leaveTypeId: types.medical, startDate: D(30), endDate: D(32) }));
  const r2 = await call(tokens.hrself, "POST", "/me/leave", form({ leaveTypeId: types.medical, startDate: D(40), endDate: D(42) }));
  ok(r1, 201);
  ok(r2, 201);
  const results = await Promise.all([r1, r2].map((r) => call(tokens.hr, "POST", `/leave/requests/${r.body.data.id}/approve`, {})));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], "5 days can't fund 3 + 3");
  const self = await call(tokens.hrself, "POST", `/leave/requests/${results[0].status === 409 ? r1.body.data.id : r2.body.data.id}/approve`, {});
  assert.equal(self.status, 403, "no self-approval, even for HR");
});

test("clarification: question required, employee sees it prominently, answers, request returns to review and the asker is notified", async () => {
  const id = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(100), endDate: D(101) })).body.data.id;
  assert.equal((await call(tokens.hr, "POST", `/leave/requests/${id}/request-info`, { question: "" })).status, 400);
  ok(await call(tokens.hr, "POST", `/leave/requests/${id}/request-info`, { question: "Who covers your shift?" }));
  assert.equal((await outbox("LEAVE_INFO_REQUESTED", users.alice, id)).length, 1);
  const mine = (await call(tokens.alice, "GET", "/me/leave")).body.data.find((r) => r.id === id);
  assert.deepEqual([mine.status, mine.latest_question], ["INFO_REQUESTED", "Who covers your shift?"]);
  assert.equal((await call(tokens.hr, "POST", `/leave/requests/${id}/approve`, {})).status, 409, "can't decide while waiting for the employee");
  assert.equal((await call(tokens.bob, "POST", `/me/leave/${id}/respond`, { message: "Not mine" })).status, 404);
  ok(await call(tokens.alice, "POST", `/me/leave/${id}/respond`, { message: "Bob covers <b>me</b>" }));
  assert.equal((await outbox("LEAVE_EMPLOYEE_RESPONDED", users.hr, id)).length, 1);
  const detail = (await call(tokens.hr, "GET", `/leave/requests/${id}`)).body.data;
  assert.equal(detail.status, "SUBMITTED");
  assert.ok(detail.messages.some((m) => m.kind === "RESPONSE" && m.body === "Bob covers <b>me</b>"), "stored as plain text, rendered as text by the client");
});

test("transfer to Upper Management: eligible reviewers only; UM decides; HR can't; return to HR", async () => {
  const id = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(110), endDate: D(110) })).body.data.id;
  const list = (await call(tokens.hr, "GET", `/leave/requests/${id}/reviewers`)).body.data.map((r) => r.id);
  assert.ok(list.includes(users.upperManagement) && list.includes(users.um2));
  for (const bad of [users.umOther, users.umOff, users.plain, users.alice, users.hr]) {
    assert.ok(!list.includes(bad));
    assert.equal((await call(tokens.hr, "POST", `/leave/requests/${id}/transfer`, { reviewerUserId: bad })).status, 400, `refused ${bad}`);
  }
  ok(await call(tokens.hr, "POST", `/leave/requests/${id}/transfer`, { reviewerUserId: users.um2, note: "Needs management view" }));
  assert.equal((await outbox("LEAVE_REQUEST_TRANSFERRED", users.um2, id)).length, 1);
  assert.equal((await call(tokens.hr, "POST", `/leave/requests/${id}/approve`, {})).status, 403, "HR can't decide while it's with UM");
  assert.equal((await call(tokens.um, "POST", `/leave/requests/${id}/approve`, {})).status, 403, "only the assigned UM");
  const queue = (await call(tokens.um2, "GET", "/leave/queue")).body.data;
  assert.ok(queue.some((r) => r.id === id) && queue.every((r) => r.assigned_reviewer_user_id === users.um2));
  const hrView = (await call(tokens.hr, "GET", "/leave/queue?stage=UM")).body.data.find((r) => r.id === id);
  assert.equal(hrView.assigned_reviewer_name, "Leave um2", "HR keeps oversight");
  ok(await call(tokens.um2, "POST", `/leave/requests/${id}/return`, { note: "HR policy question" }));
  assert.equal((await call(tokens.um2, "POST", `/leave/requests/${id}/approve`, {})).status, 403, "returned: back with HR");
  ok(await call(tokens.hr, "POST", `/leave/requests/${id}/transfer`, { reviewerUserId: users.um2 }));
  ok(await call(tokens.um2, "POST", `/leave/requests/${id}/approve`, { reason: "Approved by management" }));
  const second = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(120), endDate: D(120) })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${second}/transfer`, { reviewerUserId: users.um2 }));
  ok(await call(tokens.um2, "POST", `/leave/requests/${second}/request-info`, { question: "Is this flexible?" }));
  ok(await call(tokens.alice, "POST", `/me/leave/${second}/respond`, { message: "Yes" }));
  assert.equal((await outbox("LEAVE_EMPLOYEE_RESPONDED", users.um2, second)).length, 1, "the assigned UM hears the reply");
  ok(await call(tokens.um2, "POST", `/leave/requests/${second}/reject`, {}));
  const timeline = (await call(tokens.alice, "GET", `/leave/requests/${id}`)).body.data.messages.map((m) => m.eventType).filter(Boolean);
  assert.deepEqual(timeline, ["SUBMITTED", "TRANSFERRED", "RETURNED", "TRANSFERRED", "APPROVED"]);
});

test("confidentiality: internal notes and internal attachments never reach the employee; uploads are type-checked", async () => {
  const id = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(130), endDate: D(130) })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${id}/messages`, { body: "Internal: check payroll", internal: true }), 201);
  ok(await call(tokens.hr, "POST", `/leave/requests/${id}/messages`, { body: "Please bring the form" }), 201);
  assert.equal((await call(tokens.alice, "POST", `/leave/requests/${id}/messages`, { body: "sneaky", internal: true })).status, 403);
  const upload = (token, internal, bytes = PNG, type = "image/png") => {
    const f = new FormData();
    if (internal) f.append("internal", "true");
    f.append("file", new Blob([bytes], { type }), "x.png");
    return call(token, "POST", `/leave/requests/${id}/attachments`, f);
  };
  ok(await upload(tokens.hr, true), 201);
  ok(await upload(tokens.alice, false), 201);
  assert.equal((await upload(tokens.alice, false, Buffer.from("not a png"))).status, 400, "content must match type");
  assert.equal((await upload(tokens.alice, false, PNG, "text/html")).status, 400);
  assert.equal((await upload(tokens.bob, false)).status, 403, "other employees can't attach");
  const mine = (await call(tokens.alice, "GET", `/leave/requests/${id}`)).body.data;
  assert.ok(!JSON.stringify(mine).includes("check payroll"));
  assert.equal(mine.attachments.length, 1);
  assert.ok(mine.messages.some((m) => m.body === "Please bring the form"));
  const staff = (await call(tokens.hr, "GET", `/leave/requests/${id}`)).body.data;
  assert.equal(staff.attachments.length, 2);
  const internalAtt = staff.attachments.find((a) => a.internal).id;
  const get = (token, att) => fetch(`${server.baseUrl}/api/v1/leave/requests/${id}/attachments/${att}`, { headers: { Cookie: token, Origin: "http://localhost:5173" } });
  assert.equal((await get(tokens.alice, internalAtt)).status, 404, "an employee can't fetch an internal file even with its URL");
  assert.equal((await get(tokens.hr, internalAtt)).status, 200);
  assert.equal((await get(tokens.bob, mine.attachments[0].id)).status, 404, "another employee can't fetch it either");
  assert.equal((await call(tokens.bob, "GET", `/leave/requests/${id}`)).status, 404);
});

test("withdrawal, cancellation of approved absence (past days stay used), and amendment of a future request", async () => {
  const pending = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(140), endDate: D(140) })).body.data.id;
  ok(await call(tokens.alice, "POST", `/me/leave/${pending}/cancel`));
  assert.equal((await call(tokens.alice, "POST", `/me/leave/${pending}/cancel`)).status, 409);

  // Ongoing approved absence: yesterday → tomorrow.
  const ongoing = (await submit(tokens.alice, { leaveTypeId: types.medical, startDate: D(-1), endDate: D(1), reason: "x", halfDay: false }));
  assert.equal(ongoing.status, 400, "medical needs a document");
  const f = new FormData();
  f.append("data", JSON.stringify({ leaveTypeId: types.medical, startDate: D(-1), endDate: D(1) }));
  f.append("file", new Blob([PNG], { type: "image/png" }), "cert.png");
  const ongoingId = (await call(tokens.alice, "POST", "/me/leave", f)).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${ongoingId}/approve`, {}));
  assert.equal((await call(tokens.alice, "POST", `/me/leave/${ongoingId}/request-cancellation`, {})).status, 400, "reason required");
  ok(await call(tokens.alice, "POST", `/me/leave/${ongoingId}/request-cancellation`, { reason: "Recovered early" }));
  assert.equal((await outbox("LEAVE_CANCELLATION_REQUESTED", users.hr, ongoingId)).length, 1);
  const decided = await call(tokens.hr, "POST", `/leave/requests/${ongoingId}/cancellation`, { approve: true });
  ok(decided);
  assert.equal(decided.body.data.releasedDays, 2, "today and tomorrow released; yesterday stays used");
  const used = (await pool.query("SELECT absence_date FROM entitlement_allocations WHERE request_id = $1 AND state = 'ACTIVE'", [ongoingId])).rows;
  assert.deepEqual(used.map((r) => r.absence_date), [D(-1)]);

  // Amendment: the change replaces the original atomically on approval.
  const original = (await submit(tokens.alice, { leaveTypeId: types.annual, startDate: D(150), endDate: D(150), reason: "Plan A" })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${original}/approve`, {}));
  assert.equal((await submit(tokens.bob, { leaveTypeId: types.annual, startDate: D(151), endDate: D(151), reason: "x", amendsRequestId: original })).status, 409);
  const change = (await submit(tokens.alice, { leaveTypeId: types.annual, startDate: D(151), endDate: D(151), reason: "Plan B", amendsRequestId: original })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${change}/approve`, {}));
  const states = (await pool.query("SELECT id, status FROM leave_requests WHERE id = ANY($1)", [[original, change]])).rows;
  assert.deepEqual(Object.fromEntries(states.map((s) => [s.id, s.status])), { [original]: "CANCELLED", [change]: "APPROVED" });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM entitlement_allocations WHERE request_id = $1 AND state = 'ACTIVE'", [original])).rows[0].n, 0);
});

test("scope: site and department isolation, explicit DENY, employee self-service only", async () => {
  const id = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(160), endDate: D(160) })).body.data.id;
  const bobs = (await submit(tokens.bob, { leaveTypeId: types.unpaid, startDate: D(160), endDate: D(160) })).body.data.id;
  const deptQueue = (await call(tokens.deptReviewer, "GET", "/leave/queue")).body.data.map((r) => r.id);
  assert.ok(deptQueue.includes(id) && !deptQueue.includes(bobs), "department-limited reviewer sees only their department");
  assert.equal((await call(tokens.deptReviewer, "GET", `/leave/requests/${bobs}`)).status, 404);
  assert.equal((await call(tokens.deptReviewer, "POST", `/leave/requests/${id}/approve`, {})).status, 403, "review without leave.approve can't decide");
  assert.equal((await call(tokens.deniedHr, "POST", `/leave/requests/${id}/approve`, {})).status, 403, "explicit DENY wins");
  const other = (await submit(tokens.otherSiteWorker, { leaveTypeId: types.unpaid, startDate: D(160), endDate: D(160) })).body.data.id;
  assert.equal((await call(tokens.hr, "GET", `/leave/requests/${other}`)).status, 404, "HR is limited to their site");
  assert.ok(!(await call(tokens.hr, "GET", "/leave/queue")).body.data.some((r) => r.id === other));
  ok(await call(tokens.ceo, "GET", `/leave/requests/${other}`));
  assert.equal((await call(tokens.alice, "GET", "/leave/queue")).status, 403);
  assert.equal((await call(tokens.alice, "GET", `/employees/${emp.bob}/leave`)).status, 403);
  assert.equal((await call(tokens.alice, "POST", `/employees/${emp.bob}/leave`, { leaveTypeId: types.unpaid, startDate: D(1), endDate: D(1) })).status, 403);
});

test("rotation requests: need Rotation set up and enabled, consume rotation entitlement; Leave and Rotation stay independent", async () => {
  const noSetup = await submit(tokens.bob, { kind: "ROTATION", startDate: D(170), endDate: D(171) });
  assert.equal(noSetup.status, 409);
  assert.match(noSetup.body.error.message, /isn't set up yet/);
  const policy = await call(tokens.hr, "POST", "/rotation-policies", { name: `Leave-suite rotation ${run}`, workDays: 26, offDays: 4,
    version: { effectiveFrom: today, requiredDays: 26, earnedDays: 4 } });
  ok(policy, 201);
  ok(await call(tokens.hr, "POST", `/employees/${emp.bob}/rotation/enrollment`, { policyId: policy.body.data.id, accrualFrom: today, reason: "Synthetic" }), 201);
  ok(await call(tokens.hr, "POST", `/employees/${emp.bob}/rotation/opening-balance`, { confirm: true, lots: [
    { days: 2, earnedOn: "2026-01-01", expiresOn: D(172), source: "Register", reason: "Opening" },
    { days: 4, earnedOn: "2026-06-01", expiresOn: null, source: "Register", reason: "Opening" }] }), 201);
  const r = await submit(tokens.bob, { kind: "ROTATION", startDate: D(170), endDate: D(173) });
  ok(r, 201);
  ok(await call(tokens.hr, "POST", `/leave/requests/${r.body.data.id}/approve`, {}));
  const used = (await pool.query(
    `SELECT a.absence_date, l.expires_on FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id WHERE a.request_id = $1 ORDER BY a.absence_date`, [r.body.data.id])).rows;
  assert.deepEqual(used.map((u) => u.expires_on), [D(172), D(172), null, null], "soonest-expiring first, never past its expiry");
  const rot = (await call(tokens.bob, "GET", "/me/rotation")).body.data.entitlement.balance;
  assert.deepEqual([rot.reserved, rot.available], [4, 2]);

  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('rotation', NULL, 'DISABLED', 'synthetic')");
  try {
    assert.equal((await submit(tokens.bob, { kind: "ROTATION", startDate: D(180), endDate: D(180) })).status, 503);
    ok(await submit(tokens.bob, { leaveTypeId: types.unpaid, startDate: D(181), endDate: D(181) }), 201);
    ok(await call(tokens.bob, "GET", `/leave/requests/${r.body.data.id}`), 200);
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'rotation'");
  }
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('leave', NULL, 'DISABLED', 'synthetic')");
  try {
    assert.equal((await call(tokens.bob, "GET", "/me/leave")).status, 503);
    ok(await call(tokens.bob, "GET", "/me/rotation"));
    ok(await call(tokens.hr, "GET", "/rotation/balances"));
    ok(await call(tokens.hr, "GET", "/attendance/statuses"));
    assert.deepEqual(await runLeaveReminders(), { skipped: "leave unavailable" });
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'leave'");
  }
  assert.equal((await pool.query("SELECT status FROM leave_requests WHERE id = $1", [r.body.data.id])).rows[0].status, "APPROVED", "requests intact");
});

test("pending requests block disabling Leave; read-only blocks changes but keeps history readable", async () => {
  const { MODULES } = await import("../src/shared/modules/module-registry.js");
  assert.match(MODULES.find((m) => m.id === "leave").outstandingWork.sql, /SUBMITTED/);
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('leave', NULL, 'READ_ONLY', 'synthetic')");
  try {
    ok(await call(tokens.alice, "GET", "/me/leave"));
    assert.equal((await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(200), endDate: D(200) })).status, 409);
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'leave'");
  }
});

test("reminders: expiry thresholds once each, upcoming absence and expected return — idempotent", async () => {
  await pool.query("UPDATE entitlement_settings SET expiry_reminder_days = '{30,7,1}', upcoming_absence_reminders = true");
  await call(tokens.hr, "POST", `/employees/${emp.alice}/leave/opening-balance`, { leaveTypeId: types.annual,
    lots: [{ days: 1, earnedOn: "2026-01-01", expiresOn: D(5), source: "Register", reason: "Expiring soon" }] });
  const tomorrow = (await submit(tokens.alice, { leaveTypeId: types.unpaid, startDate: D(1), endDate: D(1) })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${tomorrow}/approve`, {}));
  const ended = (await submit(tokens.bob, { leaveTypeId: types.unpaid, startDate: D(-3), endDate: D(-1) })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${ended}/approve`, {}));
  await runLeaveReminders();
  await runLeaveReminders();
  const expiring = (await outbox("ENTITLEMENT_EXPIRING", users.alice)).filter((n) => n.payload.expiresOn === D(5));
  assert.deepEqual(expiring.map((n) => n.payload.threshold), [7], "the nearest threshold only, once");
  assert.equal((await outbox("LEAVE_UPCOMING", users.alice, tomorrow)).length, 1);
  assert.equal((await outbox("EMPLOYEE_EXPECTED_RETURN", users.hr, ended)).length, 1);
  await runLeaveReminders(D(4));
  assert.deepEqual((await outbox("ENTITLEMENT_EXPIRING", users.alice)).filter((n) => n.payload.expiresOn === D(5)).map((n) => n.payload.threshold).sort(), [1, 7]);
});

test("archiving a category keeps its requests; opening import; reports are scoped, audited and never export reasons", async () => {
  const archived = await makeType("Archived", { metered: false });
  const kept = (await submit(tokens.alice, { leaveTypeId: archived, startDate: D(210), endDate: D(210), reason: "Sensitive reason text" })).body.data.id;
  ok(await call(tokens.hr, "POST", `/leave/requests/${kept}/approve`, {}));
  ok(await call(tokens.hr, "PATCH", `/leave-types/${archived}`, { isActive: false }));
  assert.ok((await call(tokens.alice, "GET", "/me/leave")).body.data.some((r) => r.id === kept && r.status === "APPROVED"));
  assert.equal((await submit(tokens.alice, { leaveTypeId: archived, startDate: D(220), endDate: D(220) })).status, 400);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Opening balances");
  ws.addRow(["Employee ID", "Category", "Days", "Earned on", "Expires on", "Source", "Reason"]);
  const code = (await pool.query("SELECT employee_code FROM employees WHERE id = $1", [emp.bob])).rows[0].employee_code;
  ws.addRow([code, `Synthetic Annual ${run}`, 1.5, "2026-02-01", "", "Register", "Imported"]);
  ws.addRow([code, "Nope", 1, "2026-02-01", "", "Register", "Imported"]);
  const form = async () => {
    const f = new FormData();
    f.append("file", new Blob([Buffer.from(await wb.xlsx.writeBuffer())], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "o.xlsx");
    return f;
  };
  const preview = await call(tokens.hr, "POST", "/leave/opening-balances/import?mode=preview", await form());
  ok(preview);
  assert.deepEqual(preview.body.data.rows.map((r) => r.errors.length > 0), [false, true]);
  ws.spliceRows(3, 1);
  ok(await call(tokens.hr, "POST", "/leave/opening-balances/import?mode=apply", await form()));
  assert.equal((await call(tokens.hr, "POST", "/leave/opening-balances/import?mode=preview", await form())).body.data.rows[0].errors[0], "Already recorded.");

  const download = async (token, path) => {
    const r = await fetch(`${server.baseUrl}/api/v1/leave/reports/${path}`, { headers: { Cookie: token, Origin: "http://localhost:5173" } });
    return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()) };
  };
  for (const key of ["requests", "decisions", "balances", "allocation", "consumption", "upcoming", "opening"]) {
    const r = await download(tokens.hr, `${key}?from=2026-01-01&to=2027-12-31`);
    assert.equal(r.status, 200, key);
    assert.ok(!r.buffer.toString("latin1").includes("Sensitive reason"), "reasons never exported");
  }
  assert.equal((await download(tokens.alice, "requests")).status, 403);
  const own = await download(tokens.alice, "employee");
  assert.equal(own.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(own.buffer);
  const names = new Set();
  book.worksheets[0].eachRow((row, n) => { if (n > 5) names.add(row.getCell(2).value); });
  names.delete("");
  names.delete(null);
  assert.deepEqual([...names].filter((n) => n !== undefined), ["Leave alice"], "an employee exports only their own requests");
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'WORKFORCE_EXPORT_GENERATED' AND metadata->>'module' = 'leave'")).rows[0].n >= 8);
});
