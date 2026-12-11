import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, buildCreatePayload, withStepUp } from "./gate-pass-helpers.js";
import { MODULES, getModule, moduleForPermission } from "../src/shared/modules/module-registry.js";
import { claimBatch } from "../src/shared/notifications/outbox.repository.js";
import { pausedEntityTypes } from "../src/shared/modules/module-gate.js";

let server, users, tokens, departmentId, freshSite;
const draftPayload = () => buildCreatePayload({ issuingDepartmentId: departmentId });
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const apply = (token, changes, reason = "Synthetic lifecycle test") =>
  call(token, "PUT", "/cms/modules/states", { changes, reason, confirmed: true });
const company = (moduleId, state) => ({ moduleId, siteId: null, state });

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  departmentId = (await pool.query("SELECT department_id FROM users WHERE id = $1", [users.teamLead])).rows[0].department_id;
  // A site with no operational data, so DISABLED isn't refused for
  // in-progress work left by other test files.
  freshSite = (await pool.query(
    "INSERT INTO sites (code, name) VALUES ('TEST-MODULES', 'Module Test Site') ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id",
  )).rows[0].id;
  await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
     VALUES ('teamlead-modules@test.eset.local', $1, 'Module Site Lead', (SELECT id FROM roles WHERE name = 'TEAM_LEAD'), $2)
     ON CONFLICT (email) DO UPDATE SET site_id = EXCLUDED.site_id`,
    [await argon2.hash(TEST_PASSWORD), freshSite],
  );
  tokens = {};
  for (const [key, email] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", teamLead: "teamlead", guard: "guard", otherTeamLead: "teamlead-othersite", freshLead: "teamlead-modules" })) {
    tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`).catch(() => null);
  }
  tokens.ceoNoStepUp = tokens.ceo;
  tokens.ceo = await withStepUp(server.baseUrl, tokens.ceo);
  tokens.um = await withStepUp(server.baseUrl, tokens.um);
  tokens.hr = await withStepUp(server.baseUrl, tokens.hr);
});
beforeEach(async () => {
  await pool.query("DELETE FROM module_states");
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])", [[users.upperManagement, users.hr]]);
});
after(async () => {
  await pool.query("DELETE FROM module_states");
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])", [[users.upperManagement, users.hr]]);
  await server.close();
  await pool.end();
});

test("registry: every permission belongs to exactly one module and every business API mount is gated", async () => {
  const { rows } = await pool.query("SELECT code FROM permissions ORDER BY code");
  for (const { code } of rows) {
    const owners = MODULES.filter((module) => module.permissionPrefixes.some((prefix) => code.startsWith(prefix)));
    assert.equal(owners.length, 1, `${code} must belong to exactly one module (got ${owners.map((m) => m.id)})`);
    assert.ok(moduleForPermission(code));
  }
  const source = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
  const mounts = [...source.matchAll(/app\.use\("\/api\/v1([^"]*)",\s*(moduleGate\("([a-z_]+)"\),\s*)?/g)];
  const coreMounts = new Set(["/health", "/auth", "/security", "/cms", "/departments", "/users", "/roles", "/it-authority", "/positions", "/notifications", "/modules", "/dashboard", "/actions", "/announcements", "/system/jobs"]);
  for (const [, prefix, , gatedBy] of mounts) {
    if (coreMounts.has(prefix)) continue;
    assert.ok(gatedBy, `${prefix} must be gated by moduleGate()`);
    assert.ok(getModule(gatedBy).apiPrefixes.includes(prefix) || prefix.startsWith("/employees/:id/"), `${prefix} must be declared by ${gatedBy}`);
  }
  for (const module of MODULES.filter((m) => m.status === "implemented" && !m.core)) {
    for (const prefix of module.apiPrefixes) {
      assert.ok(mounts.some(([, p, , g]) => p === prefix && g === module.id), `${module.id} declares ${prefix} but app.js does not gate it`);
    }
  }
});

test("after migration every implemented module is enabled and planned modules are not implemented", async () => {
  const response = await call(tokens.teamLead, "GET", "/modules");
  assert.equal(response.status, 200);
  for (const module of response.body.data) {
    assert.equal(module.state, module.status === "implemented" ? "ENABLED" : "NOT_IMPLEMENTED", module.id);
  }
  assert.ok(response.body.data.every((module) => !("outstandingWork" in module)));
});

test("an unavailable Gate Pass blocks only Gate Pass, for existing sessions and direct API calls; re-enabling restores records", async () => {
  const created = await call(tokens.teamLead, "POST", "/gate-passes", draftPayload());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;

  // MAINTENANCE takes the same refusal path as DISABLED and is never blocked
  // by open work elsewhere in the shared test database.
  assert.equal((await apply(tokens.ceo, [company("gate_pass", "MAINTENANCE")])).status, 200);
  const blocked = await call(tokens.teamLead, "GET", `/gate-passes/${id}`);
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.error.code, "MODULE_UNAVAILABLE");
  assert.equal((await call(tokens.guard, "GET", "/gate-passes")).status, 503);
  assert.equal((await call(null, "GET", "/gate-passes")).status, 503, "company state applies before authentication");

  // Unrelated modules keep working.
  assert.equal((await call(tokens.hr, "GET", "/employees")).status, 200);
  assert.equal((await call(tokens.teamLead, "GET", "/drivers")).status, 200);
  assert.equal((await call(tokens.teamLead, "GET", "/demands")).status, 200);
  const states = await call(tokens.teamLead, "GET", "/modules");
  assert.equal(states.body.data.find((m) => m.id === "gate_pass").state, "MAINTENANCE");

  assert.equal((await apply(tokens.ceo, [company("gate_pass", "ENABLED")])).status, 200);
  const restored = await call(tokens.teamLead, "GET", `/gate-passes/${id}`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.data.id, id);
  await pool.query("DELETE FROM gate_pass_items WHERE gate_pass_id = $1", [id]).catch(() => {});
});

test("dependencies are explicit: no silent cascade, a coherent batch is accepted, cycles work", async () => {
  const refused = await apply(tokens.ceo, [company("workforce", "DISABLED")]);
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.body.error.details.problems), /Leave .*needs Workforce/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM module_states")).rows[0].n, 0, "nothing applied");

  const plan = await call(tokens.ceo, "POST", "/cms/modules/plan", { changes: [company("workforce", "DISABLED")] });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.data.valid, false);

  // Attendance and Leave depend on Workforce. They may have work in progress
  // (draft sheets; requests awaiting a decision — DISABLED would be refused),
  // so they go to MAINTENANCE in the same batch.
  // Workforce Insights (V2 Phase 5) is another dependent of Workforce.
  const batch = await apply(tokens.ceo, [...["workforce", "rotation", "workforce_insights"].map((id) => company(id, "DISABLED")), company("attendance", "MAINTENANCE"), company("leave", "MAINTENANCE")]);
  assert.equal(batch.status, 200, JSON.stringify(batch.body));
  assert.equal((await call(tokens.hr, "GET", "/employees")).status, 503);
  assert.equal((await call(tokens.hr, "GET", "/leave-types")).status, 503);
  // Workforce off: Gate Pass and Procurement keep running.
  assert.equal((await call(tokens.teamLead, "POST", "/gate-passes", draftPayload())).status, 201);
  assert.equal((await call(tokens.teamLead, "GET", "/material-catalog")).status, 200);

  // The procurement chain has a real cycle (Demand final approval writes the
  // IPO), so it can only be restricted together — in one batch.
  const chain = ["material_demand", "procurement", "ipo", "delivery_challan", "receiving"];
  assert.equal((await apply(tokens.ceo, [company("ipo", "READ_ONLY")])).status, 409);
  assert.equal((await apply(tokens.ceo, chain.map((id) => company(id, "READ_ONLY")))).status, 200);
});

test("read-only modules serve reads and refuse every write", async () => {
  assert.equal((await apply(tokens.ceo, [company("fleet", "READ_ONLY"), company("gate_pass", "READ_ONLY")])).status, 200);
  assert.equal((await call(tokens.teamLead, "GET", "/gate-passes")).status, 200);
  assert.equal((await call(tokens.teamLead, "GET", "/drivers")).status, 200);
  const write = await call(tokens.teamLead, "POST", "/gate-passes", draftPayload());
  assert.equal(write.status, 409);
  assert.equal(write.body.error.code, "MODULE_READ_ONLY");
  assert.equal((await call(tokens.ceo, "POST", "/drivers", { name: "Read Only Driver", phone: "+923009999999" })).status, 409);
  assert.equal((await call(tokens.hr, "GET", "/employees")).status, 200);
});

test("in-progress work blocks turning a module off, but read-only and maintenance stay available", async () => {
  const created = await call(tokens.teamLead, "POST", "/gate-passes", draftPayload());
  const submitted = await call(tokens.teamLead, "POST", `/gate-passes/${created.body.data.id}/submit`);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const refused = await apply(tokens.ceo, [company("gate_pass", "DISABLED")]);
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.body.error.details.problems), /awaiting approval/);
  assert.equal((await apply(tokens.ceo, [company("gate_pass", "MAINTENANCE")])).status, 200);
  const maintenance = await call(tokens.teamLead, "GET", "/gate-passes");
  assert.equal(maintenance.status, 503);
  assert.match(maintenance.body.error.message, /maintenance/);
  assert.equal((await apply(tokens.ceo, [company("gate_pass", "READ_ONLY")])).status, 200);
  await pool.query("UPDATE gate_passes SET status = 'CANCELLED', cancelled_at = now(), cancelled_by_user_id = $2, cancellation_reason = 'test cleanup' WHERE id = $1", [created.body.data.id, users.ceo]).catch(() => {});
});

test("site-specific DISABLED applies only at that site; re-enabling restores access", async () => {
  const applied = await apply(tokens.ceo, [
    { moduleId: "fleet", siteId: freshSite, state: "DISABLED" },
    { moduleId: "gate_pass", siteId: freshSite, state: "DISABLED" },
  ]);
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  const blocked = await call(tokens.freshLead, "GET", "/gate-passes");
  assert.equal(blocked.status, 503);
  assert.match(blocked.body.error.message, /turned off/);
  assert.equal((await call(tokens.freshLead, "GET", "/modules")).body.data.find((m) => m.id === "gate_pass").state, "DISABLED");
  assert.equal((await call(tokens.teamLead, "GET", "/gate-passes")).status, 200, "other sites are unaffected");
  assert.equal((await call(tokens.teamLead, "GET", "/modules")).body.data.find((m) => m.id === "gate_pass").state, "ENABLED");
  assert.equal((await call(tokens.freshLead, "GET", "/employees")).status !== 503, true, "unrelated modules stay available at that site");
  assert.equal((await apply(tokens.ceo, [
    { moduleId: "fleet", siteId: freshSite, state: "ENABLED" },
    { moduleId: "gate_pass", siteId: freshSite, state: "ENABLED" },
  ])).status, 200);
  assert.equal((await call(tokens.freshLead, "GET", "/gate-passes")).status, 200);
});

test("module state changes require a recent step-up", async () => {
  const refused = await call(tokens.ceoNoStepUp, "PUT", "/cms/modules/states", { changes: [company("rotation", "READ_ONLY")], reason: "No step-up", confirmed: true });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, "STEP_UP_REQUIRED");
});

test("protected, planned and out-of-scope changes are refused; every applied change is audited", async () => {
  for (const moduleId of ["authentication", "access_governance", "system_administration", "hse"]) {
    assert.equal((await apply(tokens.ceo, [company(moduleId, "DISABLED")])).status, 400, moduleId);
  }
  assert.equal((await apply(tokens.hr, [company("fleet", "DISABLED")])).status, 403);
  assert.equal((await call(tokens.hr, "GET", "/cms/modules")).status, 403);
  // A delegated site administrator may change only their own site.
  assert.equal((await call(tokens.ceo, "PUT", `/users/${users.upperManagement}/permissions/modules.manage`, { effect: "GRANT" })).status, 200);
  assert.equal((await apply(tokens.um, [company("fleet", "READ_ONLY"), company("gate_pass", "READ_ONLY")])).status, 403);
  assert.equal((await apply(tokens.um, [{ moduleId: "material_catalog", siteId: users.otherSite, state: "DISABLED" }])).status, 403);
  const own = await apply(tokens.um, [
    { moduleId: "fleet", siteId: users.mainSite, state: "READ_ONLY" },
    { moduleId: "gate_pass", siteId: users.mainSite, state: "READ_ONLY" },
  ]);
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const audit = await pool.query(
    "SELECT metadata FROM governance_audit_log WHERE action = 'MODULE_STATE_CHANGED' AND actor_user_id = $1 ORDER BY created_at DESC LIMIT 2",
    [users.upperManagement],
  );
  assert.equal(audit.rowCount, 2);
  assert.deepEqual(new Set(audit.rows.map((r) => r.metadata.moduleId)), new Set(["fleet", "gate_pass"]));
  assert.equal(audit.rows[0].metadata.reason, "Synthetic lifecycle test");
  assert.equal((await call(tokens.ceo, "PUT", "/cms/modules/states", { changes: [company("fleet", "ENABLED")], reason: "x" })).status, 400, "confirmation and reason are required");
});

test("background jobs of a disabled module wait in the queue instead of being voided", async () => {
  const { rows } = await pool.query(
    `INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id)
     VALUES ('SYSTEM', 'module.test.noop', 'DELIVERY_CHALLAN', gen_random_uuid(), '{}'::jsonb, 'PENDING', $1) RETURNING id`,
    [users.mainSite],
  );
  const jobId = rows[0].id;
  try {
    assert.equal((await apply(tokens.ceo, [company("receiving", "MAINTENANCE"), company("delivery_challan", "MAINTENANCE")])).status, 200);
    const paused = await pausedEntityTypes(pool);
    assert.ok(paused.includes("DELIVERY_CHALLAN"));
    const claimed = await claimBatch("SYSTEM", 500, paused);
    assert.ok(!claimed.some((row) => row.id === jobId));
    assert.equal((await pool.query("SELECT status FROM notification_outbox WHERE id = $1", [jobId])).rows[0].status, "PENDING");
    for (const row of claimed) await pool.query("UPDATE notification_outbox SET status = 'PENDING', locked_at = NULL WHERE id = $1", [row.id]);
  } finally {
    await pool.query("DELETE FROM notification_outbox WHERE id = $1", [jobId]);
  }
});

// State rows below are controlled fixtures for direct gate enforcement.
// The earlier apply/plan tests separately verify safe transition validation.
for (const [id, endpoint, mutation] of [
  ["leave", "/leave-types", "/leave-types"],
  ["workforce_insights", "/workforce-insights/overview", "/workforce-insights/staffing"],
  ["report_center", "/report-center/catalog", "/report-center/exports"],
  ["backup", "/backup", "/backup/runs"],
]) test(`${id}: direct API states preserve independent workforce, attendance and rotation access`, async () => {
  const counts = async () => (await pool.query(`SELECT (SELECT count(*) FROM employees)::int employees,
    (SELECT count(*) FROM leave_requests)::int requests,(SELECT count(*) FROM entitlement_lots)::int lots`)).rows[0];
  const before = await counts();
  try {
    for (const state of ["DISABLED", "MAINTENANCE", "READ_ONLY"]) {
      await pool.query("DELETE FROM module_states WHERE module_id=$1",[id]);
      await pool.query("INSERT INTO module_states(module_id,state,reason) VALUES($1,$2,'Synthetic gate verification')",[id,state]);
      assert.equal((await call(tokens.ceo,"GET",endpoint)).status,state === "READ_ONLY" ? 200 : 503);
      const refused = await call(tokens.ceo,"POST",mutation,{});
      assert.equal(refused.status,state === "READ_ONLY" ? 409 : 503);
      assert.equal(refused.body.error.code,state === "READ_ONLY" ? "MODULE_READ_ONLY" : "MODULE_UNAVAILABLE");
      for (const path of ["/employees","/attendance/statuses","/rotation-policies"]) {
        assert.equal((await call(tokens.hr,"GET",path)).status,200,`${id} ${state} must preserve ${path}`);
      }
      if (id === "report_center") assert.equal((await call(tokens.hr,"GET","/leave/reports")).status,200,"contextual reports remain discoverable");
      if (id === "backup") {
        assert.equal((await call(tokens.hr,"GET","/notifications/unread-count")).status,200);
        const { runJob } = await import("../src/shared/jobs/runner.js");
        assert.equal((await runJob("notifications.announcements",{trigger:"TEST"})).status,"SUCCEEDED");
        const { storageService } = await import("../src/shared/storage/storage-service.js");
        const stored = await storageService.save(Buffer.from("synthetic private storage independence"),{namespace:"workforce",gatePassId:users.hr,category:"independence",extension:"txt"});
        try { assert.equal((await storageService.read(stored.storageKey)).toString(),"synthetic private storage independence"); }
        finally { await storageService.remove(stored.storageKey); }
      }
      assert.deepEqual(await counts(),before,"state changes preserve business records and entitlement");
    }
  } finally { await pool.query("DELETE FROM module_states WHERE module_id=$1",[id]); }
});
