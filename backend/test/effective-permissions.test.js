import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, login } from "./setup.js";

let server;
let users;

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
});

after(async () => {
  await server.close();
  await pool.end();
});

// user_permission_overrides has no repository/API yet (that's future
// Workforce governance work) — tests exercise it directly, the same way
// schema.test.js exercises other tables' invariants directly.
afterEach(async () => {
  await pool.query("DELETE FROM user_permission_overrides");
});

async function permissionsFor(email) {
  const { cookie } = await login(server.baseUrl, email);
  const response = await fetch(`${server.baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: cookie, Origin: "http://localhost:5173" },
  });
  const body = await response.json();
  return new Set(body.data.user.permissions);
}

async function permissionId(code) {
  const result = await pool.query("SELECT id FROM permissions WHERE code = $1", [code]);
  return result.rows[0].id;
}

async function addOverride(userId, code, effect) {
  await pool.query(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id)
     VALUES ($1, $2, $3, $4)`,
    [userId, await permissionId(code), effect, users.admin],
  );
}

test("a user with no overrides has exactly their role's permissions", async () => {
  const permissions = await permissionsFor("teamlead@test.eset.local");

  assert.deepEqual(
    [...permissions].sort(),
    [
      // Procurement & Receiving V1 baseline for a department Team Lead:
      // operational visibility of the IPO/Delivery Challan for their own
      // department, authority to receive and to close a receiving cycle, and
      // permission-aware export. Deliberately NO financial capability —
      // procurement.view_prices / procurement.purchase / procurement.pricing
      // are all absent, which is what keeps every price out of this user's
      // API responses, documents and exports.
      // Own-attendance self-service (V2 Phase 3): own records only.
      "attendance.self.correct",
      "attendance.self.view",
      "dc.view",
      "demand.create",
      // Deleting one's own untouched DRAFT is the inverse of creating it, so
      // it sits with demand.create rather than being implied by demand.edit.
      // It reaches only DRAFTs in this Team Lead's own department.
      "demand.delete_draft",
      "demand.edit",
      "demand.submit",
      "demand.view",
      // A Team Lead raises Gate Passes, so they may SELECT an existing Driver
      // or Vehicle. Creating master data is driver.manage / vehicle.manage,
      // which they deliberately do not hold.
      "driver.view",
      "gate_pass.create",
      "gate_pass.edit_draft",
      "gate_pass.submit",
      "gate_pass.view_own",
      "ipo.view",
      // Own leave and rotation self-service (V2 Phase 4): own requests and
      // balances only; never another employee's, never a decision.
      "leave.self.cancel",
      "leave.self.create",
      "leave.self.request_cancellation",
      "leave.self.respond",
      "leave.self.view",
      // V2 Phase 7: Team Leads may export the catalogue they already manage.
      "material_catalog.export",
      "material_catalog.manage",
      "material_catalog.view",
      "procurement.export",
      "receiving.confirm",
      "receiving.receive",
      "receiving.view",
      "rotation.self.view",
      "vehicle.view",
    ],
  );
});

test("an individual GRANT adds a permission the user's role does not hold", async () => {
  await addOverride(users.teamLead, "gate_pass.approve", "GRANT");

  const permissions = await permissionsFor("teamlead@test.eset.local");

  assert.ok(permissions.has("gate_pass.approve"));
  assert.ok(permissions.has("gate_pass.create"), "role permissions are still present alongside the grant");
});

test("an individual DENY removes a permission the user's role would otherwise grant", async () => {
  await addOverride(users.siteManager, "gate_pass.approve", "DENY");

  const permissions = await permissionsFor("manager@test.eset.local");

  assert.ok(!permissions.has("gate_pass.approve"));
  assert.ok(permissions.has("gate_pass.view_site"), "unrelated role permissions are unaffected");
});

test("DENY wins even when the same permission is granted by role and the user also holds an unrelated grant", async () => {
  await addOverride(users.siteManager, "gate_pass.approve", "DENY");
  await addOverride(users.siteManager, "gate_pass.verify", "GRANT");

  const permissions = await permissionsFor("manager@test.eset.local");

  assert.ok(!permissions.has("gate_pass.approve"));
  assert.ok(permissions.has("gate_pass.verify"));
});
