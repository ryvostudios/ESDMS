// D-SET V2.1 Phase F: bulk employee actions, master-data imports and safe
// company-item merging.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";

let server, users, ceo, ceoPlain, hr, employee;
const run = Date.now().toString(36);
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });

async function workbook(headers, rows) {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Import");
  sheet.addRow(headers);
  rows.forEach((r) => sheet.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
async function upload(token, kind, buffer, mode = "preview") {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "import.xlsx");
  return apiRequest(server.baseUrl, "POST", `/api/v1/cms/imports/${kind}?mode=${mode}`, { token, body: form, isForm: true });
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  ceoPlain = await authHeader(server.baseUrl, "ceo@test.eset.local");
  ceo = await withStepUp(server.baseUrl, ceoPlain);
  hr = await authHeader(server.baseUrl, "hr@test.eset.local");
  employee = await authHeader(server.baseUrl, "employee@test.eset.local");
});
after(async () => { await server.close(); });

test("bulk status change previews without saving, then applies per employee with per-row results", async () => {
  const ids = [];
  for (const n of [1, 2]) {
    ids.push((await call(hr, "POST", "/employees", { employeeCode: `PF-${n}-${run}`, fullLegalName: `Bulk Person ${n}`, joiningDate: "2026-01-01", confirmDuplicateOverride: true })).body.data.id);
  }
  // Second employee is already inactive, so ACTIVE->INACTIVE is impossible for them.
  await pool.query("UPDATE employees SET status = 'INACTIVE' WHERE id = $1", [ids[1]]);
  const body = { action: "status", employeeIds: ids, status: "INACTIVE", reason: "Project paused" };
  assert.equal((await call(employee, "POST", "/employees/bulk", body)).status, 403);
  const preview = await call(hr, "POST", "/employees/bulk", body);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.succeeded, 1);
  assert.equal(preview.body.data.failed, 1);
  assert.match(preview.body.data.results.find((r) => !r.ok).error, /Cannot change/);
  assert.equal((await pool.query("SELECT status FROM employees WHERE id = $1", [ids[0]])).rows[0].status, "ACTIVE", "preview saves nothing");
  const applied = await call(hr, "POST", "/employees/bulk", { ...body, apply: true });
  assert.equal(applied.body.data.succeeded, 1);
  assert.equal((await pool.query("SELECT status FROM employees WHERE id = $1", [ids[0]])).rows[0].status, "INACTIVE");
  const bad = await call(hr, "POST", "/employees/bulk", { ...body, separationReason: "OTHER" });
  assert.equal(bad.status, 400, "separation reason only for resignation/termination");
});

test("master-data import: template, preview with row errors, all-or-nothing apply, audited", async () => {
  assert.equal((await call(employee, "GET", "/cms/imports")).status, 200);
  assert.equal((await call(employee, "GET", "/cms/imports")).body.data.length, 0, "no import kinds without permission");
  assert.equal((await call(employee, "GET", "/cms/imports/vehicles/template")).status, 403);
  const template = await fetch(`${server.baseUrl}/api/v1/cms/imports/vehicles/template`, { headers: { Cookie: ceoPlain } });
  assert.equal(template.status, 200);
  const sheet = new ExcelJS.Workbook();
  await sheet.xlsx.load(Buffer.from(await template.arrayBuffer()));
  assert.equal(sheet.getWorksheet("Import").getRow(1).getCell(2).text, "Registration Number");
  const headers = ["Site Code", "Registration Number", "Vehicle Type", "Make", "Model", "Color", "Owner Company"];
  const reg = `PF-${run}`.toUpperCase();
  const bad = await upload(ceoPlain, "vehicles", await workbook(headers, [["MAIN", reg, "", "Toyota"], ["MAIN", reg], ["NOPE", "X1"]]));
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  assert.equal(bad.body.data.valid, false);
  assert.match(bad.body.data.rows[1].errors.join(" "), /Duplicate/);
  assert.match(bad.body.data.rows[2].errors.join(" "), /site code/);
  assert.equal((await upload(ceoPlain, "vehicles", await workbook(headers, [["MAIN", reg]]), "apply")).status, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM vehicles WHERE registration_number = $1", [reg])).rows[0].n, 1);
  const again = await upload(ceoPlain, "vehicles", await workbook(headers, [["MAIN", reg]]), "apply");
  assert.equal(again.status, 400, "existing records are never overwritten");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'MASTER_DATA_IMPORTED' AND metadata->>'kind' = 'vehicles'")).rows[0].n, 1);
  const wrong = await upload(ceoPlain, "vehicles", await workbook(["Wrong"], [["x"]]));
  assert.equal(wrong.status, 400);
  assert.equal((await upload(ceoPlain, "nothing", await workbook(headers, [["MAIN", "A"]]))).status, 404);
});

test("catalog import reuses an existing company item by name and creates new ones", async () => {
  const uom = (await pool.query("SELECT code FROM units_of_measure WHERE is_active ORDER BY code LIMIT 1")).rows[0].code;
  const dept = (await pool.query("SELECT name FROM departments WHERE id = $1", [users.departmentA])).rows[0].name;
  const existing = (await pool.query("INSERT INTO company_items (name, created_by_user_id) VALUES ($1, $2) RETURNING id", [`PF Existing ${run}`, users.ceo])).rows[0].id;
  const headers = ["Site Code", "Department Name", "Item Name", "Default Unit Code"];
  const r = await upload(ceoPlain, "catalog", await workbook(headers, [["MAIN", dept, `pf existing   ${run}`, uom], ["MAIN", dept, `PF New ${run}`, uom]]), "apply");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const linked = await pool.query("SELECT ci.name FROM department_material_catalog d JOIN company_items ci ON ci.id = d.company_item_id WHERE d.department_id = $1 AND ci.name ILIKE $2 ORDER BY 1", [users.departmentA, `PF % ${run}`]);
  assert.deepEqual(linked.rows.map((x) => x.name), [`PF Existing ${run}`, `PF New ${run}`]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM company_items WHERE id = $1", [existing])).rows[0].n, 1);
});

test("company-item merge archives the duplicate, moves catalog membership, keeps history, and cannot be undone by restore", async () => {
  const uom = (await pool.query("SELECT id FROM units_of_measure WHERE is_active LIMIT 1")).rows[0].id;
  const mk = async (name) => (await pool.query("INSERT INTO company_items (name, created_by_user_id) VALUES ($1, $2) RETURNING id", [name, users.ceo])).rows[0].id;
  const keep = await mk(`PF Cement ${run}`);
  const dup = await mk(`PF Cement Bag ${run}`);
  await pool.query("INSERT INTO department_material_catalog (department_id, company_item_id, default_uom_id, created_by_user_id) VALUES ($1,$2,$3,$4)", [users.departmentA, dup, uom, users.ceo]);
  const path = `/material-catalog/company-items/${dup}/merge`;
  const body = { intoItemId: keep, reason: "Same physical material" };
  assert.equal((await call(ceoPlain, "POST", path, body)).status, 403, "step-up required");
  assert.equal((await call(ceo, "POST", path, { intoItemId: dup, reason: "Same physical material" })).status, 400);
  const merged = await call(ceo, "POST", path, body);
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  const item = (await pool.query("SELECT is_active, merged_into_id FROM company_items WHERE id = $1", [dup])).rows[0];
  assert.deepEqual(item, { is_active: false, merged_into_id: keep });
  const entries = await pool.query("SELECT company_item_id, is_active FROM department_material_catalog WHERE department_id = $1 AND company_item_id = ANY($2::uuid[])", [users.departmentA, [keep, dup]]);
  assert.ok(entries.rows.some((e) => e.company_item_id === keep && e.is_active), "survivor added to the department");
  assert.ok(entries.rows.some((e) => e.company_item_id === dup && !e.is_active), "duplicate's entry archived, not deleted");
  assert.equal((await call(ceo, "POST", path, body)).status, 409, "already merged");
  assert.equal((await call(ceo, "PATCH", `/material-catalog/company-items/${dup}`, { isActive: true })).status, 409, "merged items stay archived");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'COMPANY_ITEM_MERGED' AND metadata->'duplicate'->>'id' = $1", [dup])).rows[0].n, 1);
});

test("every seeded capability bundle, including the Phase E ones, can be assigned", async () => {
  const target = (await pool.query("SELECT id FROM users WHERE email = 'hr@test.eset.local'")).rows[0].id;
  const r = await call(ceo, "PUT", `/users/${target}/bundles/ADMIN_RECORDS`, { expiresAt: new Date(Date.now() + 864e5).toISOString() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const listed = await call(ceo, "GET", "/users/delegations");
  assert.ok(listed.body.data.some((d) => d.kind === "BUNDLE" && d.code === "ADMIN_RECORDS" && d.user_id === target && d.status === "ACTIVE"));
  assert.equal((await call(employee, "GET", "/users/delegations")).status, 403);
  assert.equal((await call(ceo, "PUT", `/users/${target}/bundles/NOT_A_BUNDLE`, {})).status, 400);
  assert.equal((await call(ceo, "DELETE", `/users/${target}/bundles/ADMIN_RECORDS`)).status, 200);
});

test("bulk deactivation applies the single-account rules to each account", async () => {
  const mk = async (k) => (await pool.query("INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,'x',$2,(SELECT id FROM roles WHERE name='EMPLOYEE'),$3) RETURNING id", [`pf-${k}-${run}@test.eset.local`, `PF ${k}`, users.mainSite])).rows[0].id;
  const a = await mk("a"), b = await mk("b");
  const ceoId = (await pool.query("SELECT id FROM users WHERE email = 'ceo@test.eset.local'")).rows[0].id;
  assert.equal((await call(ceoPlain, "POST", "/users/bulk/deactivate", { userIds: [a] })).status, 403, "step-up");
  assert.equal((await call(employee, "POST", "/users/bulk/deactivate", { userIds: [a] })).status, 403);
  const r = await call(ceo, "POST", "/users/bulk/deactivate", { userIds: [a, b, ceoId] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.succeeded, 2);
  assert.equal(r.body.data.results.find((x) => x.userId === ceoId).ok, false, "protected/last CEO refused");
  assert.deepEqual((await pool.query("SELECT bool_and(NOT is_active) AS off FROM users WHERE id = ANY($1::uuid[])", [[a, b]])).rows[0], { off: true });
  assert.equal((await pool.query("SELECT is_active FROM users WHERE id = $1", [ceoId])).rows[0].is_active, true);
});

test("the CEO can delegate employee-document administration to the IT Manager without granting confidential data", async () => {
  const email = `pf-it-${run}@test.eset.local`;
  const itId = (await pool.query("INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,(SELECT password_hash FROM users WHERE email='hr@test.eset.local'),'PF IT',(SELECT id FROM roles WHERE name='IT_MANAGER'),$2) RETURNING id", [email, users.mainSite])).rows[0].id;
  const itPlain = await authHeader(server.baseUrl, email);
  const emp = (await call(hr, "POST", "/employees", { employeeCode: `PF-DOC-${run}`, fullLegalName: "Doc Person", joiningDate: "2026-01-01", confirmDuplicateOverride: true })).body.data.id;
  const type = (await call(hr, "POST", "/workforce-config/document-types", { name: `PF Doc ${run}`, allowedMimeTypes: ["application/pdf"], verificationRequired: false, expiryRequired: false })).body.data.id;
  const upload = () => {
    const form = new FormData();
    form.append("documentTypeId", type);
    form.append("file", new Blob([Buffer.from("%PDF-1.4\n%pf\n1 0 obj<<>>endobj\ntrailer<<>>")], { type: "application/pdf" }), "pf.pdf");
    return apiRequest(server.baseUrl, "POST", `/api/v1/employees/${emp}/documents`, { token: itPlain, body: form, isForm: true });
  };
  assert.equal((await upload()).status, 403, "no document authority by default");
  for (const code of ["employees.view", "employee_documents.view", "employee_documents.manage", "employee_documents.download", "employee_documents.withdraw"]) {
    const r = await call(ceo, "PUT", `/users/${itId}/permissions/${code}`, { effect: "GRANT", reason: "Document administration delegated by the CEO" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const up = await upload();
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal((await call(itPlain, "GET", `/employees/${emp}/documents/${up.body.data.id}/download`)).status, 200);
  const itStepped = await withStepUp(server.baseUrl, itPlain);
  assert.equal((await call(itStepped, "POST", `/employees/${emp}/documents/${up.body.data.id}/withdraw`, { reason: "Wrong file uploaded" })).status, 200);
  assert.equal((await call(itPlain, "GET", "/recycle-bin")).status, 200, "the Recycle Bin follows the withdraw permission");
  assert.equal((await call(itPlain, "GET", `/employees/${emp}/compensation/current`)).status, 403, "compensation stays confidential");
  // Other suites expect no IT Manager in the shared test data.
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE'), is_active = false WHERE id = $1", [itId]);
});
