import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { finalizedAttendance, eventsAfter } from "../src/modules/attendance/attendance.read-model.js";
import { notifyUsers } from "../src/shared/notifications/notify.js";

// Synthetic data only. Dates are fixed in November 2026 (past dates relative
// to the suite's run date), so marking is always allowed.
const D1 = "2026-11-02";
const D2 = "2026-11-03";
let server, users, tokens, deptA, deptB, emp = {}, statusIds = {}, leaveTypeId;
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const mine = (rows) => rows.filter((row) => Object.values(emp).includes(row.employeeId));
const sheet = async (token, date = D1, siteId = users.mainSite) => {
  const response = await call(token, "GET", `/attendance/sheet?siteId=${siteId}&date=${date}`);
  if (response.status === 200) response.body.data.rows = mine(response.body.data.rows);
  return response;
};
const save = (token, entries, baseRevision, date = D1, siteId = users.mainSite) =>
  call(token, "PUT", "/attendance/sheet", { siteId, date, baseRevision, entries });

async function makeUser(email, roleName, siteId, grants = []) {
  const id = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
     VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = $4), $5)
     ON CONFLICT (email) DO UPDATE SET role_id = EXCLUDED.role_id, site_id = EXCLUDED.site_id, is_active = true RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), email.split("@")[0], roleName, siteId],
  )).rows[0].id;
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [id]);
  for (const code of grants) {
    await pool.query(
      `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason)
       SELECT $1, id, 'GRANT', $2, 'attendance test' FROM permissions WHERE code = $3`,
      [id, users.ceo, code],
    );
  }
  return id;
}

async function makeEmployee(code, name, { siteId = users.mainSite, departmentId = deptA, joining = "2026-01-01", userId = null } = {}) {
  await pool.query("UPDATE employees SET user_id = NULL WHERE user_id = $1", [userId]);
  const id = (await pool.query(
    `INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [code, name, siteId, joining, users.hr, userId],
  )).rows[0].id;
  await pool.query(
    "INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
    [id, siteId, departmentId, joining, users.hr],
  );
  return id;
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  deptA = (await pool.query("SELECT department_id FROM users WHERE id = $1", [users.teamLead])).rows[0].department_id;
  deptB = (await pool.query("SELECT department_id FROM users WHERE id = $1", [users.teamLeadOtherDept])).rows[0].department_id;
  await pool.query("DELETE FROM module_states");

  const run = Date.now().toString(36);
  users.adminLead = await makeUser("attendance-lead@test.eset.local", "EMPLOYEE", users.mainSite,
    ["attendance.view_site", "attendance.mark", "attendance.finalize", "employees.view"]);
  users.otherLead = await makeUser("attendance-lead-other@test.eset.local", "EMPLOYEE", users.otherSite,
    ["attendance.view_site", "attendance.mark", "attendance.finalize"]);
  users.selfUser = await makeUser("attendance-self@test.eset.local", "EMPLOYEE", users.mainSite);
  users.deptViewer = await makeUser("attendance-dept@test.eset.local", "TEAM_LEAD", users.mainSite, ["attendance.view_department"]);
  await pool.query("UPDATE users SET department_id = $2 WHERE id = $1", [users.deptViewer, deptA]);

  emp.one = await makeEmployee(`ATT1-${run}`, "Aamir One", { userId: users.selfUser });
  emp.two = await makeEmployee(`ATT2-${run}`, "Bilal Two", { departmentId: deptB });
  emp.late = await makeEmployee(`ATT3-${run}`, "Late Joiner", { joining: D2 });
  emp.left = await makeEmployee(`ATT4-${run}`, "Left Early");
  emp.never = await makeEmployee(`ATT5-${run}`, "Never Enrolled");
  emp.mover = await makeEmployee(`ATT6-${run}`, "Moving Mover");
  // Left Early resigned on 2026-11-05 (from employment history).
  await pool.query("UPDATE employees SET status = 'RESIGNED' WHERE id = $1", [emp.left]);
  await pool.query(
    `INSERT INTO employee_business_history (employee_id, event_type, summary, actor_user_id, created_at)
     VALUES ($1, 'STATUS_CHANGED', '{"status":"RESIGNED","previousStatus":"ACTIVE"}', $2, '2026-11-05T09:00:00+05:00')`,
    [emp.left, users.hr],
  );
  leaveTypeId = (await pool.query("INSERT INTO leave_types (name) VALUES ($1) RETURNING id", [`Annual ${run}`])).rows[0].id;

  tokens = {};
  for (const [key, email] of Object.entries({
    ceo: "ceo", hr: "hr", um: "um", teamLead: "teamlead", lead: "attendance-lead", otherLead: "attendance-lead-other", self: "attendance-self", dept: "attendance-dept", employee: "employee",
  })) tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`);
  tokens.ceoStep = await withStepUp(server.baseUrl, tokens.ceo);

  for (const row of (await call(tokens.self, "GET", "/attendance/statuses")).body.data) statusIds[row.code] = row.id;
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await pool.query("UPDATE attendance_policies SET half_day_enabled = false, correction_window_days = NULL, notify_on_finalize = false WHERE site_id IS NULL");
  await pool.query("UPDATE employees SET user_id = NULL WHERE user_id = $1", [users.selfUser]);
  await server.close();
  await pool.end();
});

test("Attendance is a registered, enabled module and nobody is enrolled automatically", async () => {
  const modules = (await call(tokens.self, "GET", "/modules")).body.data;
  assert.equal(modules.find((m) => m.id === "attendance").state, "ENABLED");
  const empty = await sheet(tokens.lead);
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.data.rows.length, 0, "none of this suite's employees appear before HR enrolls them");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM attendance_records WHERE employee_id = ANY($1::uuid[])", [Object.values(emp)])).rows[0].n, 0);
});

test("eligibility, joining and separation dates decide who is on the sheet", async () => {
  assert.equal((await call(tokens.lead, "POST", "/attendance/eligibility/enroll", { employeeIds: [emp.one], effectiveFrom: "2026-11-01", reason: "x enrol" })).status, 403);
  const enrolled = await call(tokens.hr, "POST", "/attendance/eligibility/enroll", {
    employeeIds: [emp.one, emp.two, emp.late, emp.left, emp.mover], effectiveFrom: "2026-11-01", reason: "On-site staff",
  });
  assert.equal(enrolled.status, 200, JSON.stringify(enrolled.body));
  assert.equal(enrolled.body.data.enrolled, 5);
  const again = await call(tokens.hr, "POST", "/attendance/eligibility/enroll", { employeeIds: [emp.one], effectiveFrom: "2026-11-10", reason: "Overlap" });
  assert.equal(again.body.data.alreadyEnrolled, 1, "overlapping periods are skipped, never duplicated");

  const names = async (date) => (await sheet(tokens.lead, date)).body.data.rows.map((r) => r.name).sort();
  assert.deepEqual(await names(D1), ["Aamir One", "Bilal Two", "Left Early", "Moving Mover"], "not yet joined and never enrolled are excluded");
  assert.ok((await names(D2)).includes("Late Joiner"));
  assert.ok(!(await names("2026-11-06")).includes("Left Early"), "not after separation");
});

test("permissions and site/department isolation are enforced on the server", async () => {
  assert.equal((await sheet(tokens.employee)).status, 403);
  assert.equal((await sheet(tokens.hr)).status, 200);
  assert.equal((await save(tokens.hr, [{ employeeId: emp.one, statusId: statusIds.PRESENT }], 0)).status, 403, "HR manages policy, doesn't mark by default");
  assert.equal((await sheet(tokens.otherLead)).status, 403, "other site");
  assert.equal((await save(tokens.otherLead, [{ employeeId: emp.one, statusId: statusIds.PRESENT }], 0)).status, 403);
  assert.equal((await sheet(tokens.um)).status, 200, "UM sees site attendance");
  const dept = await sheet(tokens.dept);
  assert.equal(dept.status, 200);
  assert.ok(dept.body.data.rows.length > 0 && dept.body.data.rows.every((row) => row.departmentId === deptA), "department viewers see only their department");
  assert.equal((await call(tokens.lead, "GET", "/attendance/me?month=2026-11")).status, 400, "own attendance needs a linked employee record");
  // Explicit DENY beats the role grant.
  const umDeny = await pool.query(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, 'DENY', $2, 'test' FROM permissions WHERE code = 'attendance.view_site' RETURNING id",
    [users.upperManagement, users.ceo],
  );
  assert.equal((await sheet(tokens.um)).status, 403, "DENY on UM's role permission wins");
  await pool.query("DELETE FROM user_permission_overrides WHERE id = $1", [umDeny.rows[0].id]);
});

test("drafts: explicit marks only, safe retries, stale-edit conflicts, half-day policy, future dates", async () => {
  const first = await save(tokens.lead, [{ employeeId: emp.one, statusId: statusIds.PRESENT, remarks: "On time" }], 0);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const revision = first.body.data.revision;
  const replay = await save(tokens.lead, [{ employeeId: emp.one, statusId: statusIds.PRESENT, remarks: "On time" }], 0);
  assert.equal(replay.status, 200, "a retried request after a network failure succeeds");
  assert.equal(replay.body.data.changed, 0);
  assert.equal((await save(tokens.lead, [{ employeeId: emp.two, statusId: statusIds.ABSENT }], 0)).status, 409, "stale edit");
  assert.equal((await save(tokens.lead, [{ employeeId: emp.two, statusId: statusIds.HALF_DAY }], revision)).status, 400, "half day off by default");
  assert.equal((await call(tokens.hr, "PUT", "/attendance/policy", { siteId: users.mainSite, halfDayEnabled: true, correctionWindowDays: null, notifyOnFinalize: true, notifyMissingSubmission: false })).status, 200);
  const half = await save(tokens.lead, [{ employeeId: emp.two, statusId: statusIds.HALF_DAY }], revision);
  assert.equal(half.status, 200, JSON.stringify(half.body));
  assert.equal((await save(tokens.lead, [{ employeeId: emp.never, statusId: statusIds.PRESENT }], half.body.data.revision)).status, 400, "not on the sheet");
  assert.equal((await save(tokens.lead, [{ employeeId: emp.one, statusId: statusIds.PRESENT }], 0, "2099-01-01")).status, 400, "future");
  const view = (await sheet(tokens.lead)).body.data;
  assert.equal(view.rows.filter((r) => r.category === "UNMARKED").length, 2, "nothing is marked automatically");
});

test("one record per employee per date across sites (transfer day)", async () => {
  await save(tokens.lead, [{ employeeId: emp.mover, statusId: statusIds.PRESENT }], (await sheet(tokens.lead)).body.data.session.revision);
  await pool.query(
    "INSERT INTO temporary_assignments (employee_id, site_id, department_id, start_date, end_date, reason, status, created_by_user_id) VALUES ($1, $2, NULL, $3, $3, 'Transfer day', 'ACTIVE', $4)",
    [emp.mover, users.otherSite, D1, users.hr],
  );
  const other = await sheet(tokens.ceo, D1, users.otherSite);
  const row = other.body.data.rows.find((r) => r.employeeId === emp.mover);
  assert.equal(row.recordedElsewhere !== null, true);
  assert.ok(row.flags.includes("RECORDED_AT_ANOTHER_SITE"));
  const dup = await save(tokens.ceo, [{ employeeId: emp.mover, statusId: statusIds.PRESENT }], 0, D1, users.otherSite);
  assert.equal(dup.status, 409);
  await assert.rejects(pool.query(
    "INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id) SELECT id, $1, $2, site_id FROM attendance_sessions WHERE site_id = $3 AND attendance_date = $2",
    [emp.mover, D1, users.mainSite],
  ), /duplicate key/);
  await pool.query("UPDATE temporary_assignments SET status = 'CANCELLED' WHERE employee_id = $1", [emp.mover]);
});

test("planned leave, holidays and discrepancies are shown separately from recorded attendance", async () => {
  await pool.query(
    "INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, requested_days, status) VALUES ($1, $2, $3, $3, 1, 'APPROVED')",
    [emp.one, leaveTypeId, D1],
  );
  assert.equal((await call(tokens.hr, "POST", "/attendance/holidays", { holidayDate: D1, name: "Synthetic Holiday", siteId: users.mainSite })).status, 200);
  const view = (await sheet(tokens.lead)).body.data;
  const one = view.rows.find((r) => r.employeeId === emp.one);
  assert.equal(one.plannedLeave.leaveTypeName.startsWith("Annual"), true);
  assert.equal(one.category, "PRESENT", "planned leave never overwrites recorded attendance");
  assert.ok(one.flags.includes("SCHEDULED_LEAVE_MARKED_PRESENT"));
  assert.equal(view.holiday.name, "Synthetic Holiday");

  // Leave module off: attendance keeps working, leave information is simply unavailable.
  await pool.query("INSERT INTO module_states (module_id, state, reason, changed_by_user_id) VALUES ('leave', 'DISABLED', 'test', $1)", [users.ceo]);
  const without = await sheet(tokens.lead);
  assert.equal(without.status, 200);
  assert.equal(without.body.data.leaveInformation, "unavailable");
  assert.equal(without.body.data.rows.find((r) => r.employeeId === emp.one).plannedLeave, null);
  await pool.query("DELETE FROM module_states");
});

test("finalize: refused while anyone is unmarked; bulk-marking is explicit; retries are idempotent; finalized sheets are frozen", async () => {
  let view = (await sheet(tokens.lead)).body.data;
  const refused = await call(tokens.lead, "POST", "/attendance/sheet/finalize", { siteId: users.mainSite, date: D1, revision: view.session.revision });
  assert.equal(refused.status, 409);
  assert.ok(refused.body.error.details.unmarked.length > 0);
  // "Mark remaining present" is an explicit client action, sent as entries.
  const remaining = view.rows.filter((r) => r.category === "UNMARKED").map((r) => ({ employeeId: r.employeeId, statusId: statusIds.PRESENT }));
  const saved = await save(tokens.lead, remaining, view.session.revision);
  assert.equal(saved.status, 200);
  const both = await Promise.all([1, 2].map(() => call(tokens.lead, "POST", "/attendance/sheet/finalize", { siteId: users.mainSite, date: D1, revision: saved.body.data.revision })));
  assert.deepEqual(both.map((r) => r.status), [200, 200], "concurrent/retried finalization is idempotent");
  assert.equal(both.filter((r) => r.body.data.alreadyFinalized).length, 1);
  assert.equal((await save(tokens.lead, [{ employeeId: emp.one, statusId: statusIds.ABSENT }], saved.body.data.revision)).status, 409, "no silent overwrite");
  view = (await sheet(tokens.lead)).body.data;
  const events = await pool.query("SELECT count(*)::int AS n FROM attendance_events WHERE attendance_date = $1 AND event_type = 'FINALIZED' AND employee_id = ANY($2::uuid[])", [D1, Object.values(emp)]);
  assert.equal(events.rows[0].n, view.rows.length, "one event per finalized record");
  const notice = await pool.query("SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'ATTENDANCE_FINALIZED' AND entity_id = $1", [view.session.id]);
  assert.ok(notice.rows[0].n >= 1, "configured finalize notice reached HR reviewers");
});

test("concurrent draft saves can't both win", async () => {
  const base = (await sheet(tokens.lead, D2)).body.data.session?.revision ?? 0;
  const results = await Promise.all([statusIds.PRESENT, statusIds.ABSENT].map((statusId) => save(tokens.lead, [{ employeeId: emp.late, statusId }], base, D2)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test("employee corrections: request, single decision, no self-approval, amendment history, events", async () => {
  const mine = await call(tokens.self, "GET", "/attendance/me?month=2026-11");
  assert.equal(mine.status, 200);
  assert.ok(mine.body.data.days.every((d) => d.recordId), "only own records");
  assert.equal(mine.body.data.days.find((d) => d.date === D1).status.category, "PRESENT");

  const request = await call(tokens.self, "POST", "/attendance/me/corrections", { date: D1, requestedStatusId: statusIds.APPROVED_LEAVE, explanation: "I was on approved leave." });
  assert.equal(request.status, 200, JSON.stringify(request.body));
  assert.equal((await call(tokens.self, "POST", "/attendance/me/corrections", { date: D1, requestedStatusId: statusIds.ABSENT, explanation: "Duplicate" })).status, 409);
  const reviewerNotice = await pool.query("SELECT recipient_user_id FROM notification_outbox WHERE event_type = 'ATTENDANCE_CORRECTION_REQUESTED' AND entity_id = $1", [request.body.data.id]);
  assert.ok(reviewerNotice.rows.some((row) => row.recipient_user_id === users.hr));

  // The requester can't decide their own request, even with review authority.
  await pool.query(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, 'GRANT', $2, 'test' FROM permissions WHERE code = 'attendance.corrections.review'",
    [users.selfUser, users.ceo],
  );
  assert.equal((await call(tokens.self, "POST", `/attendance/corrections/${request.body.data.id}/decide`, { decision: "APPROVE" })).status, 403);
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [users.selfUser]);

  const decisions = await Promise.all([1, 2].map(() => call(tokens.hr, "POST", `/attendance/corrections/${request.body.data.id}/decide`, { decision: "APPROVE", remarks: "Matches leave record" })));
  assert.deepEqual(decisions.map((r) => r.status).sort(), [200, 409], "a correction is applied exactly once");
  const record = (await pool.query("SELECT id, status_id, revision FROM attendance_records WHERE employee_id = $1 AND attendance_date = $2", [emp.one, D1])).rows[0];
  assert.equal(record.status_id, statusIds.APPROVED_LEAVE);
  const history = await call(tokens.hr, "GET", `/attendance/records/${record.id}/history`);
  assert.equal(history.body.data.length, 1);
  assert.equal(history.body.data[0].from_status, "Present", "the original status stays recoverable");
  const feed = await finalizedAttendance(emp.one, D1, D1);
  assert.equal(feed[0].category, "LEAVE");
  const events = (await eventsAfter(null, 5000)).filter((e) => e.record_id === record.id);
  assert.deepEqual(events.map((e) => e.event_type), ["FINALIZED", "AMENDED"]);
  const decidedNotice = await pool.query("SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'ATTENDANCE_CORRECTION_APPROVED' AND recipient_user_id = $1", [users.selfUser]);
  assert.equal(decidedNotice.rows[0].n, 1);

  const rejectMe = await call(tokens.self, "POST", "/attendance/me/corrections", { date: D1, requestedStatusId: statusIds.PRESENT, explanation: "Changed my mind" });
  assert.equal((await call(tokens.hr, "POST", `/attendance/corrections/${rejectMe.body.data.id}/decide`, { decision: "REJECT", remarks: "Leave record stands" })).status, 200);
});

test("correction evidence is decoded and private, and removal preserves its audited history", async () => {
  const request = await call(tokens.self, "POST", "/attendance/me/corrections", {
    date: D1, requestedStatusId: statusIds.PRESENT, explanation: "Synthetic evidence for this correction.",
  });
  assert.equal(request.status, 200, JSON.stringify(request.body));
  const root = `/attendance/corrections/${request.body.data.id}/evidence`;
  const upload = (token, bytes) => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "image/png" }), "synthetic.png");
    return apiRequest(server.baseUrl, "POST", `/api/v1${root}`, { token, body: form, isForm: true });
  };
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer();
  assert.equal((await upload(tokens.self, Buffer.from("invalid"))).status, 400);
  assert.equal((await upload(tokens.self, png.subarray(0, 16))).status, 400);
  assert.equal((await upload(tokens.employee, png)).status, 404);
  assert.equal((await upload(tokens.self, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
  const stored = await upload(tokens.self, png);
  assert.equal(stored.status, 200, JSON.stringify(stored.body));
  const file = stored.body.data;
  assert.equal(file.filename, "synthetic.png");
  assert.ok(!JSON.stringify(file).match(/storage|checksum/i));
  const filePath = `${root}/${file.id}`;

  await pool.query(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason)
       SELECT $1, id, 'GRANT', $2, 'synthetic evidence review' FROM permissions WHERE code = 'attendance.corrections.review'`,
    [users.otherLead, users.ceo]);
  for (const token of [tokens.employee, tokens.dept, tokens.otherLead]) {
    assert.equal((await call(token, "GET", filePath)).status, 404);
  }
  const download = await fetch(`${server.baseUrl}/api/v1${filePath}`, { headers: { Cookie: tokens.hr } });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "image/png");
  assert.equal(download.headers.get("cache-control"), "private, no-store");
  assert.equal((await sharp(Buffer.from(await download.arrayBuffer())).metadata()).width, 8);
  assert.equal((await call(tokens.self, "GET", `${root}/${randomUUID()}`)).status, 404);
  assert.equal((await call(tokens.hr, "DELETE", filePath)).status, 404);
  assert.equal((await call(tokens.self, "DELETE", filePath)).status, 200);
  assert.equal((await call(tokens.hr, "GET", filePath)).status, 404);
  assert.ok((await call(tokens.self, "GET", root)).body.data[0].removedAt);
  const audit = await pool.query("SELECT action FROM governance_audit_log WHERE metadata ->> 'attachmentId' = $1 ORDER BY created_at", [file.id]);
  assert.deepEqual(audit.rows.map(({ action }) => action), ["ATTENDANCE_EVIDENCE_ADDED", "ATTENDANCE_EVIDENCE_REMOVED"]);
  assert.equal((await call(tokens.hr, "POST", `/attendance/corrections/${request.body.data.id}/decide`, { decision: "REJECT" })).status, 200);
  assert.equal((await upload(tokens.self, png)).status, 409);
});

test("direct amendments need authority, a reason and the current revision; the correction window locks old dates", async () => {
  const record = (await pool.query("SELECT id, revision FROM attendance_records WHERE employee_id = $1 AND attendance_date = $2", [emp.two, D1])).rows[0];
  assert.equal((await call(tokens.lead, "POST", `/attendance/records/${record.id}/amend`, { statusId: statusIds.PRESENT, reason: "x lead", revision: record.revision })).status, 403);
  assert.equal((await call(tokens.hr, "POST", `/attendance/records/${record.id}/amend`, { statusId: statusIds.PRESENT, revision: record.revision })).status, 400, "reason required");
  assert.equal((await call(tokens.hr, "POST", `/attendance/records/${record.id}/amend`, { statusId: statusIds.PRESENT, reason: "Late arrival confirmed", revision: record.revision + 5 })).status, 409);
  const amended = await call(tokens.hr, "POST", `/attendance/records/${record.id}/amend`, { statusId: statusIds.PRESENT, reason: "Late arrival confirmed", revision: record.revision });
  assert.equal(amended.status, 200, JSON.stringify(amended.body));
  await call(tokens.hr, "PUT", "/attendance/policy", { siteId: users.mainSite, halfDayEnabled: true, correctionWindowDays: 1, notifyOnFinalize: false, notifyMissingSubmission: false });
  assert.equal((await call(tokens.hr, "POST", `/attendance/records/${record.id}/amend`, { statusId: statusIds.ABSENT, reason: "Too late", revision: amended.body.data.revision })).status, 409, "locked by the window");
  assert.equal((await call(tokens.self, "POST", "/attendance/me/corrections", { date: D1, requestedStatusId: statusIds.ABSENT, explanation: "Too late too" })).status, 409);
  await call(tokens.hr, "PUT", "/attendance/policy", { siteId: users.mainSite, halfDayEnabled: true, correctionWindowDays: null, notifyOnFinalize: false, notifyMissingSubmission: false });
  const audit = await pool.query("SELECT action FROM governance_audit_log WHERE action IN ('ATTENDANCE_FINALIZED','ATTENDANCE_AMENDED','ATTENDANCE_CORRECTION_DECIDED','ATTENDANCE_CONFIGURATION_CHANGED','ATTENDANCE_ELIGIBILITY_CHANGED')");
  for (const action of ["ATTENDANCE_FINALIZED", "ATTENDANCE_AMENDED", "ATTENDANCE_CORRECTION_DECIDED", "ATTENDANCE_CONFIGURATION_CHANGED", "ATTENDANCE_ELIGIBILITY_CHANGED"]) {
    assert.ok(audit.rows.some((row) => row.action === action), action);
  }
});

test("custom statuses map to a category; archiving keeps history and blocks new use; core statuses stay", async () => {
  const created = await call(tokens.hr, "POST", "/attendance/statuses", { code: `TRAINING_${Date.now() % 100000}`, label: "Training", category: "OTHER", credit: 1, shortCode: "T" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const sessionRevision = (await sheet(tokens.lead, D2)).body.data.session.revision;
  assert.equal((await save(tokens.lead, [{ employeeId: emp.two, statusId: created.body.data.id }], sessionRevision, D2)).status, 200);
  assert.equal((await call(tokens.hr, "PUT", `/attendance/statuses/${created.body.data.id}`, { label: "Training", credit: 1, shortCode: "T", sortOrder: 90, isActive: false })).status, 200);
  const view = (await sheet(tokens.lead, D2)).body.data;
  assert.equal(view.rows.find((r) => r.employeeId === emp.two).category, "OTHER", "history keeps the archived status");
  assert.ok(!view.statuses.some((s) => s.id === created.body.data.id), "archived statuses aren't offered");
  assert.equal((await save(tokens.lead, [{ employeeId: emp.one, statusId: created.body.data.id }], view.session.revision, D2)).status, 400);
  assert.equal((await call(tokens.hr, "PUT", `/attendance/statuses/${statusIds.PRESENT}`, { label: "Present", credit: 1, shortCode: "P", sortOrder: 10, isActive: false })).status, 400);
  assert.equal((await call(tokens.lead, "POST", "/attendance/statuses", { code: "SNEAKY", label: "Sneaky", category: "OTHER", credit: 1, shortCode: "S" })).status, 403);
});

test("notifications are idempotent by key", async () => {
  const client = await pool.connect();
  try {
    const notice = { eventType: "ATTENDANCE_TEST", entityType: "ATTENDANCE_SESSION", entityId: users.mainSite, siteId: users.mainSite, payload: {}, key: `attendance-idem:${Date.now()}` };
    await notifyUsers(client, [users.hr], notice);
    await notifyUsers(client, [users.hr], notice);
    const { rows } = await client.query("SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'ATTENDANCE_TEST' AND idempotency_key = $1", [`${notice.key}:${users.hr}`]);
    assert.equal(rows[0].n, 1);
  } finally {
    client.release();
  }
});

test("module lifecycle: Attendance can be restricted without affecting other modules, and comes back intact", async () => {
  const off = await call(tokens.ceoStep, "PUT", "/cms/modules/states", { changes: [{ moduleId: "attendance", siteId: null, state: "DISABLED" }], reason: "Attendance off", confirmed: true });
  assert.equal(off.status, 409, "a draft sheet is in progress");
  assert.match(JSON.stringify(off.body), /draft attendance sheets/);
  assert.equal((await call(tokens.ceoStep, "PUT", "/cms/modules/states", { changes: [{ moduleId: "attendance", siteId: null, state: "READ_ONLY" }], reason: "Freeze", confirmed: true })).status, 200);
  assert.equal((await sheet(tokens.lead)).status, 200);
  assert.equal((await save(tokens.lead, [{ employeeId: emp.one, statusId: statusIds.PRESENT }], 1, D2)).status, 409);
  assert.equal((await call(tokens.ceoStep, "PUT", "/cms/modules/states", { changes: [{ moduleId: "attendance", siteId: null, state: "MAINTENANCE" }], reason: "Maintenance", confirmed: true })).status, 200);
  assert.equal((await sheet(tokens.lead)).status, 503);
  assert.equal((await call(tokens.self, "GET", "/attendance/me?month=2026-11")).status, 503);
  for (const [token, path] of [[tokens.hr, "/employees"], [tokens.teamLead, "/gate-passes"], [tokens.ceo, "/drivers"], [tokens.ceo, "/demands"], [tokens.ceo, "/cms/overview"], [tokens.hr, "/leave-types"]]) {
    assert.equal((await call(token, "GET", path)).status, 200, path);
  }
  assert.equal((await call(tokens.ceoStep, "PUT", "/cms/modules/states", { changes: [{ moduleId: "attendance", siteId: null, state: "ENABLED" }], reason: "Back", confirmed: true })).status, 200);
  const back = await call(tokens.self, "GET", "/attendance/me?month=2026-11");
  assert.equal(back.status, 200);
  assert.equal(back.body.data.days.find((d) => d.date === D1).status.category, "LEAVE", "records preserved across the outage");
});
