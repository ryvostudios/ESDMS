import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";

let server, users, tokens;
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const created = [];
async function createRole(token, body) {
  const response = await call(token, "POST", "/roles", { description: "", fieldAudience: "NONE", ...body });
  if (response.status === 200) created.push(response.body.data.id);
  return response;
}
const unique = (name) => `${name} ${Math.random().toString(36).slice(2, 7)}`;

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  tokens = {};
  for (const [key, email] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", employee: "employee", other: "admin-othersite" })) {
    tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`);
  }
  // roles.manage is reserved governance authority: HR/UM manage roles only
  // after the CEO explicitly delegates it.
  for (const id of [users.hr, users.upperManagement]) {
    const granted = await call(tokens.ceo, "PUT", `/users/${id}/permissions/roles.manage`, { effect: "GRANT", reason: "Delegated role management (test)" });
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
  }
  for (const key of ["ceo", "hr", "um"]) tokens[key] = await withStepUp(server.baseUrl, tokens[key]);
});
after(async () => {
  const employeeRole = (await pool.query("SELECT id FROM roles WHERE name = 'EMPLOYEE'")).rows[0].id;
  await pool.query("UPDATE users SET role_id = $1 WHERE role_id = ANY($2::uuid[])", [employeeRole, created]);
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])", [[users.employee, users.hr, users.upperManagement]]);
  await server.close();
  await pool.end();
});

test("existing roles become read-only system roles with an exact field-audience mapping", async () => {
  const { rows } = await pool.query("SELECT name, is_system, field_audience FROM roles WHERE is_system ORDER BY name");
  const audience = Object.fromEntries(rows.map((row) => [row.name, row.field_audience]));
  assert.deepEqual(audience, {
    ADMIN: "NONE", ARCHIVE_SERVICE: "NONE", CEO: "ALL", EMPLOYEE: "NONE", GATE_GUARD: "NONE", HR: "HR", IT_MANAGER: "NONE", SITE_MANAGER: "NONE", TEAM_LEAD: "NONE", UPPER_MANAGEMENT: "MANAGEMENT",
  });
  await assert.rejects(pool.query("UPDATE roles SET name = 'Chief' WHERE name = 'CEO'"), /system roles cannot be renamed/);
  await assert.rejects(pool.query("DELETE FROM roles WHERE name = 'EMPLOYEE'"), /archived, never deleted/);
  const list = await call(tokens.hr, "GET", "/roles");
  assert.equal(list.status, 200);
  const hrRole = list.body.data.find((role) => role.name === "HR");
  assert.equal(hrRole.isSystem, true);
  assert.equal(hrRole.editable, false);
  assert.equal((await call(tokens.ceo, "PUT", `/roles/${hrRole.id}`, { name: "HR", description: "", fieldAudience: "HR", permissions: [], revision: 1 })).status, 403);
});

test("by default HR and UM can view roles but not manage them; managing is CEO-delegated", async () => {
  const { rows } = await pool.query(
    `SELECT r.name, p.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE p.code LIKE 'roles.%' ORDER BY r.name, p.code`,
  );
  assert.deepEqual(rows.map((row) => `${row.name}:${row.code}`), ["CEO:roles.manage", "CEO:roles.view", "HR:roles.view", "IT_MANAGER:roles.manage", "IT_MANAGER:roles.view", "UPPER_MANAGEMENT:roles.view"]);
  const plainUmToken = await authHeader(server.baseUrl, "um@test.eset.local");
  assert.equal((await call(tokens.hr, "GET", "/roles")).status, 200);
  assert.equal((await call(plainUmToken, "GET", "/roles")).status, 200);
});

test("the full catalog is visible to HR and UM with honest grantable/protected flags", async () => {
  assert.equal((await call(tokens.employee, "GET", "/roles/catalog")).status, 403);
  const catalog = await call(tokens.hr, "GET", "/roles/catalog");
  assert.equal(catalog.status, 200);
  const all = catalog.body.data.flatMap((group) => group.permissions);
  const total = (await pool.query("SELECT count(*)::int AS n FROM permissions")).rows[0].n;
  assert.equal(all.length, total, "nothing is hidden from the catalog");
  const byCode = Object.fromEntries(all.map((p) => [p.code, p]));
  assert.equal(byCode["employees.view"].grantable, true);
  assert.equal(byCode["users.view"].protected, true);
  assert.equal(byCode["users.view"].grantable, false);
  assert.equal(byCode["gate_pass.approve"].grantable, false);
  assert.match(byCode["gate_pass.approve"].reason, /permissions you hold/);
  assert.ok(catalog.body.data.some((group) => group.moduleName === "Gate Pass"));
  assert.ok(all.every((p) => p.label && !/^[a-z_]+\.[a-z_.]+$/.test(p.label)), "labels are human-readable");
  assert.equal((await call(tokens.um, "GET", "/roles/catalog")).status, 200);
});

test("delegation ceilings: HR and UM can only build roles from authority they may delegate", async () => {
  const ok = await createRole(tokens.hr, { name: unique("Assistant HR"), permissions: ["employees.view", "leave.approve"], fieldAudience: "HR" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  for (const [token, permissions] of [
    [tokens.hr, ["users.view"]],
    [tokens.hr, ["roles.manage"]],
    [tokens.hr, ["employees.account.create"]],
    [tokens.hr, ["gate_pass.approve"]],
    [tokens.um, ["employees.update"]],
    [tokens.um, ["workforce.all_sites"]],
  ]) {
    assert.equal((await createRole(token, { name: unique("Escalation"), permissions })).status, 403, permissions.join());
  }
  assert.equal((await createRole(tokens.hr, { name: unique("Mgmt fields"), permissions: [], fieldAudience: "MANAGEMENT" })).status, 403);
  assert.equal((await createRole(tokens.hr, { name: unique("Company wide"), permissions: [], siteId: users.otherSite })).status, 403);
  for (const name of ["CEO", "ceo", "IT Manager", "HR"]) {
    assert.ok([400, 409].includes((await createRole(tokens.ceo, { name, permissions: [] })).status), name);
  }
  const attempts = await pool.query("SELECT count(*)::int AS n FROM roles WHERE name LIKE 'Escalation%'");
  assert.equal(attempts.rows[0].n, 0);
});

test("custom role assignment, effective permissions, DENY precedence and immediate effect on sessions", async () => {
  const role = await createRole(tokens.hr, { name: unique("Store Keeper"), permissions: ["employees.view"] });
  const roleName = (await pool.query("SELECT name, site_id FROM roles WHERE id = $1", [role.body.data.id])).rows[0];
  assert.equal(roleName.site_id, users.mainSite, "a site administrator's role belongs to their site");

  const before = await call(tokens.employee, "GET", "/auth/me");
  assert.ok(!before.body.data.user.permissions.includes("employees.view"));
  const assigned = await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: roleName.name });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const after = await call(tokens.employee, "GET", "/auth/me");
  assert.ok(after.body.data.user.permissions.includes("employees.view"), "existing session sees the new role immediately");

  const preview = await call(tokens.hr, "POST", "/roles/preview", { permissions: ["employees.view", "leave.approve"], userId: users.employee });
  assert.equal(preview.status, 200);
  assert.ok(preview.body.data.effective.includes("leave.approve"));

  assert.equal((await call(tokens.ceo, "PUT", `/users/${users.employee}/permissions/employees.view`, { effect: "DENY", reason: "Synthetic DENY test" })).status, 200);
  const denied = await call(tokens.employee, "GET", "/auth/me");
  assert.ok(!denied.body.data.user.permissions.includes("employees.view"), "explicit DENY beats the role grant");
  const previewDenied = await call(tokens.hr, "POST", "/roles/preview", { permissions: ["employees.view"], userId: users.employee });
  assert.deepEqual(previewDenied.body.data.denied, ["employees.view"]);
  await call(tokens.ceo, "DELETE", `/users/${users.employee}/permissions/employees.view`);

  // A site-owned role can't be given to a user at another site.
  assert.equal((await call(tokens.ceo, "PATCH", `/users/${users.otherSiteAdmin}/role`, { role: roleName.name })).status, 403);
  // The CEO role itself is never assignable.
  assert.equal((await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: "CEO" })).status, 400);
  const overview = await call(tokens.ceo, "GET", `/users/${users.employee}/permissions`);
  assert.ok(overview.body.data.assignableRoles.includes(roleName.name));
  assert.ok(!overview.body.data.assignableRoles.includes("CEO"));

  await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: "EMPLOYEE" });
});

test("editing is revisioned, site-bounded and audited; archival is safe", async () => {
  const role = await createRole(tokens.hr, { name: unique("Site Engineer"), permissions: ["employees.view"] });
  const id = role.body.data.id;
  const detail = await call(tokens.hr, "GET", `/roles/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.editable, true);
  const name = detail.body.data.name;

  const updated = await call(tokens.hr, "PUT", `/roles/${id}`, { name, description: "Updated", fieldAudience: "NONE", permissions: ["employees.view", "leave.approve"], revision: 1 });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal((await call(tokens.hr, "PUT", `/roles/${id}`, { name, description: "", fieldAudience: "NONE", permissions: [], revision: 1 })).status, 409, "stale revision");
  assert.equal((await call(tokens.hr, "PUT", `/roles/${id}`, { name, description: "", fieldAudience: "NONE", permissions: ["gate_pass.approve"], revision: 2 })).status, 403);

  // Another site's administrator can't see or change it.
  assert.equal((await call(tokens.other, "GET", `/roles/${id}`)).status, 403, "no roles.view for ADMIN");
  const otherSiteRole = await createRole(tokens.ceo, { name: unique("Other Site Role"), permissions: [], siteId: users.otherSite });
  assert.equal((await call(tokens.hr, "GET", `/roles/${otherSiteRole.body.data.id}`)).status, 404);

  assert.equal((await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: name })).status, 200);
  const blocked = await call(tokens.hr, "POST", `/roles/${id}/archive`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error.message, /still have this role/);
  await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: "EMPLOYEE" });
  assert.equal((await call(tokens.hr, "POST", `/roles/${id}/archive`)).status, 200);
  assert.equal((await call(tokens.ceo, "PATCH", `/users/${users.employee}/role`, { role: name })).status, 400, "archived roles are not assignable");
  assert.equal((await call(tokens.hr, "POST", `/roles/${id}/restore`)).status, 200);

  const history = await call(tokens.hr, "GET", `/roles/${id}`);
  assert.deepEqual(history.body.data.history.map((entry) => entry.action), ["ROLE_RESTORED", "ROLE_ARCHIVED", "ROLE_UPDATED", "ROLE_CREATED"]);
  const update = history.body.data.history.find((entry) => entry.action === "ROLE_UPDATED");
  assert.deepEqual(update.metadata.added, ["leave.approve"]);
});

test("templates are suggestions filtered by the viewer's ceiling; Admin Lead is attendance-only and carries nothing confidential", async () => {
  const templates = await call(tokens.hr, "GET", "/roles/templates");
  assert.equal(templates.status, 200);
  const adminLead = templates.body.data.find((template) => template.key === "admin_lead");
  assert.ok(adminLead);
  assert.ok(["attendance.mark", "attendance.finalize", "attendance.view_site"].every((code) => adminLead.permissions.includes(code)));
  assert.ok(adminLead.permissions.every((code) => /^(attendance|employees\.view)/.test(code)), "no payroll, price or governance authority");
  assert.ok(adminLead.grantable.every((code) => adminLead.permissions.includes(code)));
  const procurement = templates.body.data.find((template) => template.key === "procurement_manager");
  assert.deepEqual(procurement.grantable, [], "HR holds none of the procurement permissions");
  const known = new Set((await pool.query("SELECT code FROM permissions")).rows.map((row) => row.code));
  for (const template of templates.body.data) {
    for (const code of template.permissions) assert.ok(known.has(code), `${template.key}: ${code}`);
  }
});
