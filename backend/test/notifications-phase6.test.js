import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, buildCreatePayload, withStepUp } from "./gate-pass-helpers.js";
import { withTransaction } from "../src/shared/db/with-transaction.js";
import { notifyUsers } from "../src/shared/notifications/notify.js";
import { CATEGORIES, EVENTS, present, pushText } from "../src/shared/notifications/registry.js";
import { deliverPush } from "../src/shared/notifications/push.service.js";
import { PROVIDERS } from "../src/shared/actions/registry.js";
import { JOBS } from "../src/shared/jobs/registry.js";
import { runJob, schedulerAuthorized } from "../src/shared/jobs/runner.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";
import { addDays } from "../src/shared/entitlements/ledger.js";

// V2 Phase 6: notification registry, center, preferences, push, Action
// Center, jobs, announcements and administration. Synthetic data only.
let server, users, tokens = {};
const today = currentDateInAppTimezone();
const call = (token, method, p, body) => apiRequest(server.baseUrl, method, `/api/v1${p}`, { token, body });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
const run = Date.now().toString(36);

async function submittedGatePass(extra = {}) {
  const created = await call(tokens.teamLead, "POST", "/gate-passes", buildCreatePayload({ issuingDepartmentId: users.departmentA, ...extra }));
  const id = created.body.data.gatePass?.id || created.body.data.id;
  ok(await call(tokens.teamLead, "POST", `/gate-passes/${id}/submit`));
  return id;
}
const inApp = (userId, type, entityId) => pool.query(
  "SELECT * FROM notification_outbox WHERE channel = 'IN_APP' AND recipient_user_id = $1 AND event_type = $2 AND entity_id = $3", [userId, type, entityId]).then((r) => r.rows);
const fakeSub = (n) => ({ endpoint: `https://push.example.test/${run}/${n}`, keys: { p256dh: "B".repeat(40), auth: "A".repeat(16) }, label: `Synthetic ${n}` });

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  const emails = { ceo: "ceo", hr: "hr", um: "um", employee: "employee", admin: "admin", manager: "manager", teamLead: "teamlead", guard: "guard", otherGuard: "guard-othersite" };
  for (const [k, e] of Object.entries(emails)) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await server.close();
  await pool.end();
});

test("registry: every produced event type is registered, with a real category and module", () => {
  const src = path.resolve("src");
  const produced = new Set();
  for (const f of fs.readdirSync(src, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const s = fs.readFileSync(path.join(src, f), "utf8");
    // Only user notifications: the literal sits in an IN_APP row or a
    // notify*() call (business history and document jobs also say eventType).
    for (const m of s.matchAll(/eventType: "([A-Z0-9_]+)"/g)) {
      const last = [...s.slice(Math.max(0, m.index - 250), m.index).matchAll(/IN_APP|notify[A-Za-z]*\(|recordHistory|"SYSTEM"|"WHATSAPP"/g)].at(-1)?.[0];
      if (last === "IN_APP" || last?.startsWith("notify")) produced.add(m[1]);
    }
  }
  assert.ok(produced.size > 30);
  for (const type of produced) assert.ok(EVENTS.has(type), `${type} is produced but not registered`);
  for (const def of EVENTS.values()) {
    assert.ok(def.title && def.module, def.type);
    if (typeof def.category !== "function") assert.ok(CATEGORIES[def.category], `${def.type} category`);
  }
});

test("registry: presentation shows whitelisted text only; push text is generic", () => {
  const secret = "PRIVATE-MEDICAL-REASON";
  for (const def of EVENTS.values()) {
    const row = { event_type: def.type, entity_type: "LEAVE_REQUEST", entity_id: crypto.randomUUID(), payload: { reason: secret, remarks: secret, explanation: secret, phone: secret } };
    const shown = JSON.stringify(present(row));
    assert.ok(!shown.includes(secret), `${def.type} leaks a free-text field`);
    assert.ok(!JSON.stringify(pushText(row)).includes(secret));
    const link = present(row).link;
    assert.ok(link === null || (link.startsWith("/") && !link.startsWith("//")), `${def.type} link`);
  }
  assert.equal(present({ event_type: "NOT_REGISTERED", payload: { x: 1 } }).title, "Notification");
  const missing = (date) => present({ event_type: "ATTENDANCE_SUBMISSION_MISSING", payload: { date } }).link;
  assert.equal(missing("2026-12-04"), "/attendance?date=2026-12-04", "opens the missing day");
  assert.equal(missing("2026-12-04&x=//evil"), "/attendance", "anything else falls back");
});

test("notification wording is versioned, applies to new authorized in-app messages and preserves security defaults", async () => {
  const type = "ATTENDANCE_CORRECTION_APPROVED";
  const endpoint = `/notifications/admin/templates/${type}`;
  const original = EVENTS.get(type).title;
  const posted = async (payload) => {
    const id = crypto.randomUUID();
    await withTransaction((client) => notifyUsers(client, [users.employee], {
      eventType: type, entityType: "ATTENDANCE_CORRECTION", entityId: id, siteId: users.mainSite,
      payload: { reason: "synthetic confidential field", ...payload }, key: `wording:${id}`,
    }));
    return id;
  };
  const older = await posted({ date: "2026-10-05" });
  const stepped = await withStepUp(server.baseUrl, tokens.ceo);
  const template = { title: "{{event}} in {{category}}", summary: "Attendance date {{date}}" };
  ok(await call(tokens.employee, "GET", endpoint), 403);
  ok(await call(tokens.employee, "POST", `${endpoint}/preview`, template), 403);
  ok(await call(tokens.ceo, "PUT", endpoint, { revision: 0, template }), 403);
  const sample = await call(stepped, "POST", `${endpoint}/preview`, template);
  ok(sample);
  assert.match(sample.body.data.summary, /2026-10-15/);
  for (const title of ["{{reason}}", "<img src=x>", "{{ event }}", "{{date.toString}}"]) {
    ok(await call(stepped, "PUT", endpoint, { revision: 0, template: { title, summary: null } }), 400);
  }
  const required = "/notifications/admin/templates/SECURITY_MFA_RESET";
  ok(await call(stepped, "PUT", required, { revision: 0, template }), 403);
  ok(await call(stepped, "PUT", endpoint, { revision: 0, template }));
  ok(await call(stepped, "PUT", endpoint, { revision: 0, template }), 409);
  const newer = await posted({ date: "2026-10-07" });
  const missing = await posted({});
  ok(await call(stepped, "PUT", endpoint, { revision: 1, template: { title: null, summary: null } }));
  const restored = await posted({ date: "2026-10-08" });
  const feed = (await call(tokens.employee, "GET", "/notifications?category=ATTENDANCE&pageSize=50")).body.data;
  const item = (id) => feed.find((notice) => notice.entityId === id);
  assert.equal(item(older).title, original);
  assert.equal(item(newer).title, `${original} in Attendance`);
  assert.equal(item(newer).summary, "Attendance date 2026-10-07");
  assert.equal(item(missing).summary, null);
  assert.equal(item(restored).title, original);
  assert.ok(!JSON.stringify(feed).includes("synthetic confidential field"));
  assert.ok(!(await call(tokens.guard, "GET", "/notifications")).body.data.some((notice) => notice.entityId === newer));
  const history = (await call(stepped, "GET", endpoint)).body.data.history;
  assert.deepEqual(history.map(({ revision }) => revision), [2, 1]);
  assert.equal(pushText({ event_type: type }).body, original);
});

test("gate pass: submission notifies approvers, rejection the requester; reading never changes the pass", async () => {
  const id = await submittedGatePass();
  assert.equal((await inApp(users.siteManager, "GATE_PASS_SUBMITTED", id)).length, 1);
  assert.equal((await inApp(users.admin, "GATE_PASS_SUBMITTED", id)).length, 1);
  assert.equal((await inApp(users.teamLead, "GATE_PASS_SUBMITTED", id)).length, 0, "the requester isn't an approver");

  const list = await call(tokens.manager, "GET", "/notifications?unread=true");
  ok(list);
  const n = list.body.data.find((x) => x.entityId === id && x.eventType === "GATE_PASS_SUBMITTED");
  assert.ok(n && n.title && n.link === `/gate-passes/${id}` && n.read === false);
  assert.equal(n.payload, undefined, "raw payload is never returned");
  assert.ok(list.body.meta.unread >= 1);

  const before = (await call(tokens.manager, "GET", "/notifications/unread-count")).body.data.unread;
  ok(await call(tokens.manager, "POST", `/notifications/${n.id}/read`));
  assert.equal((await call(tokens.manager, "GET", "/notifications/unread-count")).body.data.unread, before - 1);
  assert.equal((await pool.query("SELECT status FROM gate_passes WHERE id = $1", [id])).rows[0].status, "PENDING_APPROVAL", "read doesn't complete the task");
  assert.ok((await call(tokens.admin, "GET", "/notifications?unread=true")).body.data.some((x) => x.id !== n.id && x.entityId === id), "read state is per user");
  assert.equal((await call(tokens.teamLead, "POST", `/notifications/${n.id}/read`)).status, 404, "can't touch someone else's notification");

  ok(await call(tokens.manager, "POST", `/gate-passes/${id}/reject`, { reason: "Synthetic private reason" }));
  const rejected = (await call(tokens.teamLead, "GET", "/notifications")).body.data.find((x) => x.entityId === id && x.eventType === "GATE_PASS_REJECTED");
  assert.ok(rejected);
  assert.ok(!JSON.stringify(rejected).includes("Synthetic private reason"));

  ok(await call(tokens.teamLead, "POST", "/notifications/read-all", { category: "GATE_PASS" }));
  assert.ok(!(await call(tokens.teamLead, "GET", "/notifications?unread=true&category=GATE_PASS")).body.data.length);
  assert.equal((await call(tokens.teamLead, "GET", "/notifications?pageSize=500")).status, 400);
});

test("recipients: only people who can still open a gate pass are told; lost access hides details but keeps history", async () => {
  const deny = (code) => pool.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason)
    SELECT $1, id, 'DENY', $2, 'phase 7 review' FROM permissions WHERE code = $3`, [users.teamLead, users.ceo, code]);
  const undeny = () => pool.query("DELETE FROM user_permission_overrides WHERE user_id = $1 AND reason = 'phase 7 review'", [users.teamLead]);
  const kept = await submittedGatePass();
  ok(await call(tokens.manager, "POST", `/gate-passes/${kept}/approve`));
  assert.equal((await inApp(users.teamLead, "GATE_PASS_APPROVED", kept)).length, 1, "requester with access is told");

  const id = await submittedGatePass();
  await deny("gate_pass.view_own");
  try {
    ok(await call(tokens.manager, "POST", `/gate-passes/${id}/reject`, { reason: "Synthetic" }));
    assert.equal((await inApp(users.teamLead, "GATE_PASS_REJECTED", id)).length, 0, "a requester who lost access isn't told");
    const shown = (await call(tokens.teamLead, "GET", "/notifications?pageSize=50")).body.data.find((x) => x.entityId === kept && x.eventType === "GATE_PASS_APPROVED");
    assert.ok(shown, "history is kept");
    assert.equal(shown.restricted, true);
    assert.equal(shown.summary, null);
    assert.equal(shown.link, null);
    assert.equal(shown.title, "Gate pass approved");
  } finally {
    await undeny();
  }
  const back = (await call(tokens.teamLead, "GET", "/notifications?pageSize=50")).body.data.find((x) => x.entityId === kept && x.eventType === "GATE_PASS_APPROVED");
  assert.ok(back.link && back.summary && !back.restricted, "details return with access");

  // Overdue job: the requester who lost access isn't reminded either.
  const gp = await submittedGatePass({ expectedReturnDate: addDays(today, 1) });
  ok(await call(tokens.manager, "POST", `/gate-passes/${gp}/approve`));
  await pool.query("UPDATE gate_passes SET status = 'VEHICLE_OUTSIDE', departure_at = now(), departure_odometer = 1, departure_by_user_id = $3, expected_return_date = $2 WHERE id = $1", [gp, addDays(today, -2), users.guard]);
  await deny("gate_pass.view_own");
  try {
    await runJob("gate_pass.overdue-returns", { trigger: "TEST" });
    assert.equal((await inApp(users.teamLead, "GATE_PASS_RETURN_OVERDUE", gp)).length, 0);
    assert.equal((await inApp(users.siteManager, "GATE_PASS_RETURN_OVERDUE", gp)).length, 1, "approvers who can view are reminded");
  } finally {
    await undeny();
  }
});

test("notification center: role notices stay at their site; disabled modules hide links", async () => {
  const id = await submittedGatePass();
  ok(await call(tokens.manager, "POST", `/gate-passes/${id}/approve`));
  assert.ok((await call(tokens.guard, "GET", "/notifications")).body.data.some((x) => x.entityId === id));
  assert.ok(!(await call(tokens.otherGuard, "GET", "/notifications")).body.data.some((x) => x.entityId === id));
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('gate_pass', NULL, 'DISABLED', 'synthetic')");
  try {
    const n = (await call(tokens.teamLead, "GET", "/notifications")).body.data.find((x) => x.entityId === id && x.eventType === "GATE_PASS_APPROVED");
    assert.ok(n && n.link === null && n.available === false);
    const actions = (await call(tokens.manager, "GET", "/actions")).body.data;
    assert.ok(!actions.items.some((x) => x.module === "gate_pass"));
    assert.ok(actions.unavailable.some((u) => u.module === "gate_pass"));
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'gate_pass'");
  }
});

test("preferences: opt-out removes in-app delivery, mandatory events ignore it and can't be switched off", async () => {
  ok(await call(tokens.manager, "PUT", "/notifications/preferences", { items: [{ key: "category:GATE_PASS", channel: "IN_APP", enabled: false }] }));
  const id = await submittedGatePass();
  assert.equal((await inApp(users.siteManager, "GATE_PASS_SUBMITTED", id)).length, 0, "opted out");
  assert.equal((await inApp(users.admin, "GATE_PASS_SUBMITTED", id)).length, 1, "only for the person who opted out");
  await pool.query("DELETE FROM notification_preferences WHERE user_id = $1", [users.siteManager]);

  assert.equal((await call(tokens.employee, "PUT", "/notifications/preferences", { items: [{ key: "event:LEAVE_INFO_REQUESTED", channel: "IN_APP", enabled: false }] })).status, 400);
  ok(await call(tokens.employee, "PUT", "/notifications/preferences", { items: [{ key: "category:LEAVE", channel: "IN_APP", enabled: false }] }));
  const entityId = crypto.randomUUID();
  await withTransaction((c) => notifyUsers(c, [users.employee], { eventType: "LEAVE_INFO_REQUESTED", entityType: "LEAVE_REQUEST", entityId, siteId: users.mainSite, payload: {}, key: `t:${entityId}` }));
  assert.equal((await inApp(users.employee, "LEAVE_INFO_REQUESTED", entityId)).length, 1, "mandatory despite the opt-out");
  assert.equal((await call(tokens.employee, "PUT", "/notifications/preferences", { items: [{ key: "category:NOPE", channel: "IN_APP", enabled: false }] })).status, 400);
  assert.equal((await call(tokens.employee, "PUT", "/notifications/preferences", { items: [{ key: "category:LEAVE", channel: "WHATSAPP", enabled: true }] })).status, 400);

  const p = (await call(tokens.employee, "GET", "/notifications/preferences")).body.data;
  assert.equal(p.channels.find((c) => c.id === "PUSH").state, "NOT_CONFIGURED");
  assert.equal(p.channels.find((c) => c.id === "EMAIL").state, "NOT_AVAILABLE");
});

test("company defaults: notifications.manage only, audited, and a user's own choice wins", async () => {
  assert.equal((await call(tokens.hr, "PUT", "/notifications/admin/defaults", { items: [{ key: "category:GATE_PASS", channel: "IN_APP", enabled: false }] })).status, 403);
  ok(await call(tokens.ceo, "PUT", "/notifications/admin/defaults", { items: [{ key: "category:GATE_PASS", channel: "IN_APP", enabled: false }] }));
  try {
    ok(await call(tokens.admin, "PUT", "/notifications/preferences", { items: [{ key: "category:GATE_PASS", channel: "IN_APP", enabled: true }] }));
    const id = await submittedGatePass();
    assert.equal((await inApp(users.siteManager, "GATE_PASS_SUBMITTED", id)).length, 0, "company default off");
    assert.equal((await inApp(users.admin, "GATE_PASS_SUBMITTED", id)).length, 1, "own choice wins");
    assert.ok((await pool.query("SELECT 1 FROM governance_audit_log WHERE action = 'NOTIFICATION_DEFAULTS_CHANGED'")).rowCount >= 1);
  } finally {
    await pool.query("DELETE FROM notification_defaults");
  }
});

test("push: opt-in subscriptions, endpoints never returned, delivery states are honest", async () => {
  assert.deepEqual((await call(tokens.employee, "GET", "/notifications/push/config")).body.data, { configured: false, publicKey: null });
  assert.equal((await call(tokens.employee, "POST", "/notifications/push/subscriptions", { ...fakeSub(0), endpoint: "http://insecure.example.test/x" })).status, 400);
  ok(await call(tokens.employee, "POST", "/notifications/push/subscriptions", fakeSub(1)));
  const devices = (await call(tokens.employee, "GET", "/notifications/push/devices")).body.data;
  assert.equal(devices.length, 1);
  assert.ok(!JSON.stringify(devices).includes("push.example.test"), "endpoint not exposed");

  // No PUSH delivery until the user turns push on (off by default).
  const e1 = crypto.randomUUID();
  await withTransaction((c) => notifyUsers(c, [users.employee], { eventType: "ANNOUNCEMENT_PUBLISHED", entityType: "ANNOUNCEMENT", entityId: e1, siteId: users.mainSite, payload: {}, key: `p:${e1}` }));
  assert.equal((await pool.query("SELECT 1 FROM notification_outbox WHERE channel = 'PUSH' AND entity_id = $1", [e1])).rowCount, 0);
  ok(await call(tokens.employee, "PUT", "/notifications/preferences", { items: [{ key: "category:ANNOUNCEMENTS", channel: "PUSH", enabled: true }] }));
  const e2 = crypto.randomUUID();
  await withTransaction((c) => notifyUsers(c, [users.employee], { eventType: "ANNOUNCEMENT_PUBLISHED", entityType: "ANNOUNCEMENT", entityId: e2, siteId: users.mainSite, payload: { title: "x" }, key: `p:${e2}` }));
  const [job] = (await pool.query("SELECT * FROM notification_outbox WHERE channel = 'PUSH' AND entity_id = $1", [e2])).rows;
  assert.ok(job);
  assert.deepEqual(job.payload, {}, "push rows carry no content");

  assert.equal((await deliverPush(job, { env: {} })).status, "DISABLED", "no VAPID keys: not configured");
  const env = { VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:ops@example.test" };
  const sent = [];
  assert.equal((await deliverPush(job, { env, sender: { sendNotification: async (s, body) => sent.push(JSON.parse(body)) } })).status, "SENT");
  assert.equal(sent[0].body, EVENTS.get("ANNOUNCEMENT_PUBLISHED").title, "generic text only");
  assert.equal((await deliverPush({ ...job, created_at: new Date(Date.now() - 25 * 3600_000) }, { env, sender: { sendNotification: async () => assert.fail() } })).status, "VOID");
  const gone = Object.assign(new Error("gone"), { statusCode: 410 });
  assert.equal((await deliverPush(job, { env, sender: { sendNotification: async () => { throw gone; } } })).status, "VOID");
  assert.equal((await call(tokens.employee, "GET", "/notifications/push/devices")).body.data.length, 0, "410 revokes the device");

  // A shared browser moves to whoever subscribed last; revoking is per user.
  ok(await call(tokens.employee, "POST", "/notifications/push/subscriptions", fakeSub(2)));
  ok(await call(tokens.hr, "POST", "/notifications/push/subscriptions", fakeSub(2)));
  assert.equal((await call(tokens.employee, "GET", "/notifications/push/devices")).body.data.length, 0);
  const [hrDevice] = (await call(tokens.hr, "GET", "/notifications/push/devices")).body.data;
  assert.equal((await call(tokens.employee, "DELETE", `/notifications/push/devices/${hrDevice.id}`)).status, 404);
  ok(await call(tokens.hr, "POST", "/notifications/push/unsubscribe", { endpoint: fakeSub(2).endpoint }));
  assert.equal((await call(tokens.hr, "GET", "/notifications/push/devices")).body.data.length, 0);
});

test("action center: items come from module services, follow permissions, and match the dashboard", async () => {
  const id = await submittedGatePass();
  const mgr = (await call(tokens.manager, "GET", "/actions?module=gate_pass")).body.data;
  assert.ok(mgr.items.some((x) => x.id === `gp:${id}` && x.to === `/gate-passes/${id}`));
  assert.ok(!(await call(tokens.teamLead, "GET", "/actions")).body.data.items.some((x) => x.id === `gp:${id}`), "requester can't approve");
  assert.ok(!(await call(tokens.employee, "GET", "/actions")).body.data.items.some((x) => x.module === "gate_pass"));

  const summary = (await call(tokens.manager, "GET", "/actions/summary")).body.data;
  const attention = (await call(tokens.manager, "GET", "/dashboard/attention")).body.data;
  const s = summary.providers.find((p) => p.id === "gate_pass.approvals");
  assert.equal(attention.find((a) => a.id === "gate_pass.approvals").count, s.count, "same source, same number");
  assert.equal(s.count, (await call(tokens.manager, "GET", "/actions?provider=gate_pass.approvals&pageSize=100")).body.data.total);

  const searched = (await call(tokens.manager, "GET", `/actions?search=${encodeURIComponent((await pool.query("SELECT gate_pass_number FROM gate_passes WHERE id = $1", [id])).rows[0].gate_pass_number)}`)).body.data;
  assert.deepEqual(searched.items.map((x) => x.id), [`gp:${id}`]);
  assert.equal((await call(tokens.manager, "GET", "/actions?sort=sideways")).status, 400);

  ok(await call(tokens.manager, "POST", `/gate-passes/${id}/approve`));
  assert.ok(!(await call(tokens.manager, "GET", "/actions")).body.data.items.some((x) => x.id === `gp:${id}`), "gone once the module says it's done");

  const failing = { id: "test.failing", module: "gate_pass", label: "Broken", permissions: [], list: async () => { throw new Error("synthetic failure"); } };
  PROVIDERS.push(failing);
  try {
    const r = (await call(tokens.manager, "GET", "/actions")).body.data;
    assert.ok(r.providerErrors.some((e) => e.id === "test.failing"));
    assert.equal((await call(tokens.manager, "GET", "/actions/summary")).body.data.providers.find((p) => p.id === "test.failing").count, null, "unknown, not zero");
  } finally {
    PROVIDERS.splice(PROVIDERS.indexOf(failing), 1);
  }
});

test("jobs: overdue returns remind once, runs are recorded and locked, the scheduler entry point is token-only", async () => {
  const id = await submittedGatePass({ expectedReturnDate: addDays(today, 1) });
  ok(await call(tokens.manager, "POST", `/gate-passes/${id}/approve`));
  await pool.query("UPDATE gate_passes SET status = 'VEHICLE_OUTSIDE', departure_at = now(), departure_odometer = 1000, departure_by_user_id = $3, expected_return_date = $2 WHERE id = $1", [id, addDays(today, -2), users.guard]);
  const first = await runJob("gate_pass.overdue-returns", { trigger: "TEST" });
  assert.equal(first.status, "SUCCEEDED");
  await runJob("gate_pass.overdue-returns", { trigger: "TEST" });
  assert.equal((await inApp(users.teamLead, "GATE_PASS_RETURN_OVERDUE", id)).length, 1, "idempotent");
  assert.ok((await call(tokens.manager, "GET", "/actions?provider=gate_pass.overdue")).body.data.items.some((x) => x.id === `gp-overdue:${id}` && x.priority === "HIGH"));
  const [row] = (await pool.query("SELECT status, trigger, attempts FROM job_runs WHERE job = 'gate_pass.overdue-returns' AND run_key = $1", [today])).rows;
  assert.equal(row.status, "SUCCEEDED");
  assert.ok(row.attempts >= 2);

  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(hashtext('job:' || $1))", ["gate_pass.overdue-returns"]);
    assert.equal((await runJob("gate_pass.overdue-returns")).skipped, "already running");
  } finally {
    await holder.query("SELECT pg_advisory_unlock(hashtext('job:' || $1))", ["gate_pass.overdue-returns"]);
    holder.release();
  }
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('gate_pass', NULL, 'DISABLED', 'synthetic')");
  try {
    assert.equal((await runJob("gate_pass.overdue-returns")).skipped, "module unavailable");
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'gate_pass'");
  }
  for (const j of JOBS) assert.ok(j.id && j.module && typeof j.run === "function");

  const token = "t".repeat(40);
  assert.equal(schedulerAuthorized(`Bearer ${token}`, {}), false, "disabled without a token");
  assert.equal(schedulerAuthorized(`Bearer ${token}`, { JOB_RUNNER_TOKEN: "short" }), false, "a weak token is refused");
  assert.equal(schedulerAuthorized(`Bearer ${"x".repeat(40)}`, { JOB_RUNNER_TOKEN: token }), false);
  assert.equal(schedulerAuthorized(`Bearer ${token}`, { JOB_RUNNER_TOKEN: token }), true);
  const http = await fetch(`${server.baseUrl}/api/v1/system/jobs/run`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173", Cookie: tokens.ceo }, body: "{}" });
  assert.equal(http.status, 404, "a user session can't trigger jobs");
});

test("announcements: scoped publishing, one delivery, plain text, safe edits", async () => {
  const draft = { category: "COMPANY", title: "Synthetic site notice", body: "<script>alert(1)</script> Plain text only." };
  assert.equal((await call(tokens.employee, "POST", "/announcements", draft)).status, 403);
  assert.equal((await call(tokens.hr, "POST", "/announcements", { ...draft, category: "TECHNICAL" })).status, 403, "technical needs IT authority");
  assert.equal((await call(tokens.hr, "POST", "/announcements", { ...draft, siteId: users.otherSite })).status, 403, "HR stays within its site");
  const created = await call(tokens.hr, "POST", "/announcements", draft);
  ok(created);
  const a = created.body.data;
  assert.equal(a.siteId, users.mainSite);
  assert.ok(!(await call(tokens.employee, "GET", "/announcements")).body.data.some((x) => x.id === a.id), "drafts aren't visible");

  const pub = await call(tokens.hr, "POST", `/announcements/${a.id}/publish`, { revision: a.revision });
  ok(pub);
  const mine = (await call(tokens.employee, "GET", "/announcements")).body.data.find((x) => x.id === a.id);
  assert.equal(mine.body, draft.body, "stored and returned as text, never rendered here");
  assert.ok(!(await call(tokens.otherGuard, "GET", "/announcements")).body.data.some((x) => x.id === a.id), "other site doesn't see it");
  assert.equal((await inApp(users.employee, "ANNOUNCEMENT_PUBLISHED", a.id)).length, 1);
  assert.equal((await inApp(users.hr, "ANNOUNCEMENT_PUBLISHED", a.id)).length, 0, "the publisher isn't notified");
  assert.equal((await call(tokens.hr, "POST", `/announcements/${a.id}/publish`, { revision: pub.body.data.revision })).status, 409, "published once");
  await runJob("notifications.announcements", { trigger: "TEST" });
  assert.equal((await inApp(users.employee, "ANNOUNCEMENT_PUBLISHED", a.id)).length, 1, "the job doesn't deliver again");

  assert.equal((await call(tokens.hr, "PATCH", `/announcements/${a.id}`, { roles: ["HR"], revision: pub.body.data.revision })).status, 409, "audience fixed after publishing");
  ok(await call(tokens.hr, "PATCH", `/announcements/${a.id}`, { title: "Synthetic site notice (corrected)", revision: pub.body.data.revision }));
  assert.equal((await call(tokens.hr, "PATCH", `/announcements/${a.id}`, { title: "Stale", revision: pub.body.data.revision })).status, 409, "stale revision");
  ok(await call(tokens.hr, "POST", `/announcements/${a.id}/archive`));
  assert.ok(!(await call(tokens.employee, "GET", "/announcements")).body.data.some((x) => x.id === a.id));

  // Scheduled: published now for later; the job delivers it when due.
  const later = (await call(tokens.ceo, "POST", "/announcements", { ...draft, title: "Scheduled synthetic", publishAt: new Date(Date.now() + 3600_000).toISOString() })).body.data;
  ok(await call(tokens.ceo, "POST", `/announcements/${later.id}/publish`, { revision: later.revision }));
  assert.equal((await inApp(users.employee, "ANNOUNCEMENT_PUBLISHED", later.id)).length, 0);
  await pool.query("UPDATE announcements SET publish_at = now() - interval '1 minute' WHERE id = $1", [later.id]);
  await runJob("notifications.announcements", { trigger: "TEST", today: addDays(today, 1) });
  assert.equal((await inApp(users.employee, "ANNOUNCEMENT_PUBLISHED", later.id)).length, 1);
  assert.ok((await pool.query("SELECT 1 FROM governance_audit_log WHERE action = 'ANNOUNCEMENT_CHANGED' AND metadata->>'announcementId' = $1", [a.id])).rowCount >= 3);
});

test("administration: honest provider states, metadata only, and no resend of uncertain deliveries", async () => {
  assert.equal((await call(tokens.hr, "GET", "/notifications/admin/health")).status, 403);
  const health = (await call(tokens.ceo, "GET", "/notifications/admin/health")).body.data;
  const state = (c) => health.providers.find((p) => p.channel === c).state;
  assert.equal(state("PUSH"), "NOT_CONFIGURED");
  assert.equal(state("WHATSAPP"), "SIMULATED");
  assert.equal(state("EMAIL"), "NOT_AVAILABLE");
  assert.ok((await call(tokens.ceo, "GET", "/notifications/admin/catalog")).body.data.events.length >= 40);

  const mk = async (status) => (await pool.query(
    `INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, recipient_phone, recipient_site_id, idempotency_key, payload, status, attempts)
     VALUES ('WHATSAPP','GATE_PASS_APPROVED','GATE_PASS',$1,'+920000000000',$4,$2,'{"storageKey":"x"}',$3,3) RETURNING id`, [crypto.randomUUID(), `adm:${crypto.randomUUID()}`, status, users.mainSite])).rows[0].id;
  const uncertain = await mk("UNCERTAIN");
  const failed = await mk("FAILED");
  const failures = (await call(tokens.ceo, "GET", "/notifications/admin/failures")).body.data;
  assert.ok(!JSON.stringify(failures).includes("+920000000000") && !JSON.stringify(failures).includes("storageKey"), "no recipient or payload");
  assert.equal(failures.find((f) => f.id === uncertain).retryable, false);
  assert.equal((await call(tokens.ceo, "POST", `/notifications/admin/failures/${uncertain}/retry`)).status, 409);
  ok(await call(tokens.ceo, "POST", `/notifications/admin/failures/${failed}/retry`));
  assert.equal((await pool.query("SELECT status FROM notification_outbox WHERE id = $1", [failed])).rows[0].status, "PENDING");
  assert.equal((await call(tokens.ceo, "POST", `/notifications/admin/failures/${failed}/retry`)).status, 409, "only a definite failure");
  await pool.query("UPDATE notification_outbox SET status = 'VOID' WHERE id = ANY($1)", [[uncertain, failed]]);
});
