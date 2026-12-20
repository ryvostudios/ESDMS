// D-SET V2.1 Phase C: database-enforced option lists, sites, units of measure,
// contract types, separation reasons and delete-if-never-used master data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pool from "../src/config/database.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";

let server, users, ceo, hr, employee;
const run = Date.now().toString(36).toUpperCase();
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const code = (p) => `${p}_${run}`.replace(/[^A-Z0-9_]/g, "").slice(0, 40);

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  [ceo, hr, employee] = await Promise.all(["ceo", "hr", "employee"].map((u) => authHeader(server.baseUrl, `${u}@test.eset.local`)));
});
after(async () => { await server.close(); });

test("option lists: readable by every signed-in user, managed only with business_options.manage", async () => {
  const read = await call(employee, "GET", "/cms/options/gate_pass_purpose");
  assert.equal(read.status, 200);
  assert.ok(read.body.data.some((o) => o.code === "RETURNABLE" && o.isActive));
  assert.equal((await call(employee, "GET", "/cms/options/no_such_list")).status, 404);
  assert.equal((await call(hr, "POST", "/cms/option-lists/vehicle_type", { code: "FORKLIFT", label: "Forklift" })).status, 403);
  const lists = await call(ceo, "GET", "/cms/option-lists");
  assert.equal(lists.body.data.length, 8);
});

test("option integrity is enforced by the database: unknown refused, archived refused for new values, in-use never deleted", async () => {
  const type = code("TUG");
  const created = await call(ceo, "POST", "/cms/option-lists/vehicle_type", { code: type.toLowerCase(), label: `Tug ${run}` });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.code, type);
  assert.equal((await call(ceo, "POST", "/cms/option-lists/vehicle_type", { code: type, label: `Tug again ${run}` })).status, 409);

  const site = users.mainSite;
  const vehicle = (await pool.query(
    "INSERT INTO vehicles (site_id, registration_number, vehicle_type, created_by_user_id) VALUES ($1,$2,$3,$4) RETURNING id",
    [site, `P3-${run}`, type, users.ceo])).rows[0].id;
  await assert.rejects(pool.query("INSERT INTO vehicles (site_id, registration_number, vehicle_type, created_by_user_id) VALUES ($1,$2,'SPACESHIP',$3)",
    [site, `P3X-${run}`, users.ceo]), (e) => e.code === "23503" && e.constraint === "vehicles_vehicle_type_option_fk");

  assert.equal((await call(ceo, "POST", `/cms/option-lists/vehicle_type/${type}/archive`)).status, 200);
  await assert.rejects(pool.query("INSERT INTO vehicles (site_id, registration_number, vehicle_type, created_by_user_id) VALUES ($1,$2,$3,$4)",
    [site, `P3Y-${run}`, type, users.ceo]), (e) => e.constraint === "business_option_active");
  await assert.doesNotReject(pool.query("UPDATE vehicles SET registration_number = $2 WHERE id = $1", [vehicle, `P3Z-${run}`]),
    "historical rows keep an archived value and stay editable");

  const del = await call(ceo, "DELETE", `/cms/option-lists/vehicle_type/${type}`);
  assert.equal(del.status, 409, "in use: archive, never delete");
  assert.equal((await call(ceo, "POST", `/cms/option-lists/vehicle_type/${type}/restore`)).status, 200);

  const unused = code("UNUSED");
  await call(ceo, "POST", "/cms/option-lists/driver_type", { code: unused, label: `Unused ${run}` });
  assert.equal((await call(ceo, "DELETE", `/cms/option-lists/driver_type/${unused}`)).status, 200);
  const audit = await pool.query("SELECT metadata->>'operation' AS op FROM governance_audit_log WHERE action='BUSINESS_OPTION_CHANGED' AND metadata->>'code' = $1 ORDER BY created_at", [unused]);
  assert.deepEqual(audit.rows.map((r) => r.op), ["create", "delete"]);
});

test("system options the code depends on cannot be archived or deleted; labels can change", async () => {
  for (const [list, opt] of [["demand_exclusion_category", "OUT_OF_BUDGET"], ["driver_type", "COMPANY"], ["separation_reason", "OTHER"]]) {
    assert.equal((await call(ceo, "POST", `/cms/option-lists/${list}/${opt}/archive`)).status, 409, `${list}.${opt}`);
    assert.equal((await call(ceo, "DELETE", `/cms/option-lists/${list}/${opt}`)).status, 409, `${list}.${opt}`);
  }
  const renamed = await call(ceo, "PATCH", "/cms/option-lists/gate_pass_purpose/SAMPLE", { label: `Sample (renamed ${run})` });
  assert.equal(renamed.status, 200);
  await call(ceo, "PATCH", "/cms/option-lists/gate_pass_purpose/SAMPLE", { label: "Sample" });
});

test("the API reports unknown and archived options as validation errors", () => {
  for (const [error, message] of [
    [{ code: "23503", constraint: "gate_passes_purpose_option_fk" }, /Choose an option/],
    [{ code: "23514", constraint: "business_option_active" }, /archived/],
  ]) {
    let sent;
    const res = { status(c) { sent = { c }; return this; }, json(b) { sent.b = b; return this; } };
    errorHandler(error, {}, res, () => {});
    assert.equal(sent.c, 400);
    assert.match(sent.b.error.message, message);
  }
});

test("contract types: stored on drafts, frozen once finalized", async () => {
  const emp = (await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id) VALUES ($1,'Phase C Contract',$2,'2026-01-01',$3) RETURNING id",
    [`P3C-${run}`, users.mainSite, users.hr])).rows[0].id;
  const draft = await call(ceo, "POST", `/employees/${emp}/contracts`, { kind: "ORIGINAL", contractType: "FIXED_TERM" });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.equal(draft.body.data.contract_type, "FIXED_TERM");
  assert.equal((await call(ceo, "POST", `/employees/${emp}/contracts`, { kind: "ORIGINAL", contractType: "NOT_A_TYPE" })).status, 400);
  const current = (await pool.query(
    `INSERT INTO employee_contracts (employee_id, contract_number, kind, status, contract_type, created_by_user_id)
     VALUES ($1, $2, 'ORIGINAL', 'CURRENT', 'PERMANENT', $3) RETURNING id`, [emp, `EC-P3-${run}`, users.ceo])).rows[0].id;
  await assert.rejects(pool.query("UPDATE employee_contracts SET contract_type = 'PROBATION' WHERE id = $1", [current]), /immutable/);
});

test("separation reasons: recorded with a resignation or termination only", async () => {
  const emp = (await call(hr, "POST", "/employees", { employeeCode: `P3S-${run}`, fullLegalName: `Phase C Leaver ${run}`, joiningDate: "2026-01-01", confirmDuplicateOverride: true })).body.data.id;
  assert.equal((await call(hr, "POST", `/employees/${emp}/status`, { status: "INACTIVE", reason: "Leave of absence", separationReason: "RESIGNATION" })).status, 400);
  assert.equal((await call(hr, "POST", `/employees/${emp}/status`, { status: "RESIGNED", reason: "Moving abroad", separationReason: "NOT_A_REASON" })).status, 400);
  const ok = await call(hr, "POST", `/employees/${emp}/status`, { status: "RESIGNED", reason: "Moving abroad", separationReason: "RESIGNATION" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const detail = await call(hr, "GET", `/employees/${emp}`);
  assert.equal(detail.body.data.separationReason, "RESIGNATION");
  await assert.rejects(pool.query("UPDATE employees SET status = 'ACTIVE' WHERE id = $1", [emp]), /separation_reason_status/);
});

test("sites: create, rename (code immutable), archive guarded, restore, delete only if never used", async () => {
  assert.equal((await call(hr, "POST", "/cms/site-admin", { code: "NOPE", name: "Nope" })).status, 403);
  const created = await call(ceo, "POST", "/cms/site-admin", { code: `s-${run}`.slice(0, 20), name: `Phase C Site ${run}` });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(created.body.data.code, `S-${run}`.slice(0, 20));
  assert.equal((await call(ceo, "POST", "/cms/site-admin", { code: created.body.data.code, name: "Duplicate code" })).status, 409);
  assert.equal((await call(ceo, "PATCH", `/cms/site-admin/${id}`, { code: "CHANGED" })).status, 400, "the code is immutable");
  assert.equal((await call(ceo, "PATCH", `/cms/site-admin/${id}`, { name: `Renamed ${run}` })).status, 200);

  const busy = await call(ceo, "POST", `/cms/site-admin/${users.mainSite}/archive`);
  assert.equal(busy.status, 409, "a site with current employees or active users cannot be archived");
  assert.equal((await call(ceo, "DELETE", `/cms/site-admin/${users.mainSite}`)).status, 409, "a used site is never deleted");

  assert.equal((await call(ceo, "POST", `/cms/site-admin/${id}/archive`)).status, 200);
  assert.equal((await call(ceo, "POST", `/cms/site-admin/${id}/restore`)).status, 200);
  assert.equal((await call(ceo, "DELETE", `/cms/site-admin/${id}`)).status, 200);
  const ops = await pool.query("SELECT metadata->>'operation' AS op FROM governance_audit_log WHERE action='CONFIGURATION_CHANGED' AND metadata->>'table'='sites' AND metadata->>'targetId'=$1 ORDER BY created_at", [id]);
  assert.deepEqual(ops.rows.map((r) => r.op), ["create", "update", "update", "update", "delete"]);
});

test("units of measure: full lifecycle; a unit in the catalog is archived, never deleted", async () => {
  const created = await call(ceo, "POST", "/cms/units-of-measure", { code: `u${run}`.slice(0, 20), name: `Phase C Unit ${run}` });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal((await call(ceo, "PATCH", `/cms/units-of-measure/${id}`, { name: `Renamed unit ${run}` })).status, 200);
  const item = (await pool.query("INSERT INTO company_items (name, created_by_user_id) VALUES ($1,$2) RETURNING id", [`P3 Item ${run}`, users.ceo])).rows[0].id;
  await pool.query("INSERT INTO department_material_catalog (department_id, company_item_id, default_uom_id, created_by_user_id) VALUES ($1,$2,$3,$4)",
    [users.departmentA, item, id, users.ceo]);
  assert.equal((await call(ceo, "DELETE", `/cms/units-of-measure/${id}`)).status, 409);
  assert.equal((await call(ceo, "POST", `/cms/units-of-measure/${id}/archive`)).status, 200);
  assert.equal((await call(ceo, "POST", `/cms/units-of-measure/${id}/restore`)).status, 200);
  const unused = await call(ceo, "POST", "/cms/units-of-measure", { code: `x${run}`.slice(0, 20), name: `Unused unit ${run}` });
  assert.equal((await call(ceo, "DELETE", `/cms/units-of-measure/${unused.body.data.id}`)).status, 200);
  assert.equal((await call(hr, "GET", "/cms/units-of-measure")).status, 403);
});

test("departments, positions and employment types: delete only if never used", async () => {
  const dept = await call(ceo, "POST", "/departments", { name: `P3 Dept ${run}`, siteId: users.mainSite });
  assert.equal(dept.status, 201, JSON.stringify(dept.body));
  assert.equal((await call(ceo, "DELETE", `/departments/${dept.body.data.id}`)).status, 200);
  assert.equal((await call(ceo, "DELETE", `/departments/${users.departmentA}`)).status, 409, "a department with history is archived, never deleted");
  const type = await call(ceo, "POST", "/employment-types", { code: `P3T${run}`.slice(0, 20), name: `P3 Type ${run}` });
  assert.equal(type.status, 201, JSON.stringify(type.body));
  assert.equal((await call(ceo, "DELETE", `/employment-types/${type.body.data.id}`)).status, 200);
});

test("Phase C permissions are CEO-held and delegable through the configuration bundle, never confidential", async () => {
  const { rows } = await pool.query(
    `SELECT p.code FROM permission_bundle_permissions bp JOIN permission_bundles b ON b.id = bp.bundle_id JOIN permissions p ON p.id = bp.permission_id
      WHERE b.code = 'ADMIN_CONFIGURATION' AND p.code IN ('sites.manage','business_options.manage','units_of_measure.manage')`);
  assert.equal(rows.length, 3);
  const roles = await pool.query(
    `SELECT DISTINCT r.name FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE p.code IN ('sites.manage','business_options.manage','units_of_measure.manage')`);
  assert.deepEqual(roles.rows.map((r) => r.name), ["CEO"]);
});
