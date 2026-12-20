// D-SET V2.1 data-management hardening and record-level retention purge.
// Runs against an isolated, freshly migrated database with synthetic data and
// synthetic retention policies; nothing here touches the shared test data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { createTemporaryTestDatabase } from "./support/temporary-database.js";

let temporary, db, site, ceoId, hrId;
const clients = [];
const TYPES = ["EMPLOYEE_RECORD", "EMPLOYEE_DOCUMENT", "EMPLOYEE_CONTRACT", "ATTENDANCE", "LEAVE", "GATE_PASS", "PROCUREMENT", "GOVERNANCE_AUDIT"];
const connect = async () => { const c = new pg.Client({ connectionString: temporary.url }); await c.connect(); clients.push(c); return c; };
const q = (sql, params) => db.query(sql, params);
const one = async (sql, params) => (await q(sql, params)).rows[0];

async function user(email, role) {
  return (await one("INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,'x',$1,(SELECT id FROM roles WHERE name=$2),$3) RETURNING id", [email, role, site])).id;
}
async function employee(code, status = "ACTIVE") {
  return (await one("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, status) VALUES ($1,$1,$2,'2020-01-01',$3,$4) RETURNING id",
    [code, site, hrId, status])).id;
}
// Moves a row's timestamps into the past (protective triggers paused).
async function backdate(table, id, columns, when = "now() - interval '3 years'") {
  await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  await q(`UPDATE ${table} SET ${columns.map((c) => `${c} = ${when}`).join(", ")} WHERE id = $1`, [id]);
  await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
}
async function attendance(employeeId, date) {
  const session = (await one("INSERT INTO attendance_sessions (site_id, attendance_date) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id", [site, date]))?.id
    ?? (await one("SELECT id FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2", [site, date])).id;
  return (await one("INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id) VALUES ($1,$2,$3,$4) RETURNING id", [session, employeeId, date, site])).id;
}
const backup = () => q(`INSERT INTO backup_runs (kind, trigger, status, verified_at, started_at, summary) VALUES ('FULL','TEST','COMPLETED', now(), now(), '{"complete": true}'::jsonb)`);
const policies = async (months = 1) => { for (const t of TYPES) await q("INSERT INTO retention_policies (record_type, retention_months, basis, approved_by_name) VALUES ($1,$2,'Synthetic test policy','Test') ON CONFLICT (record_type) DO UPDATE SET retention_months = EXCLUDED.retention_months, is_active = true", [t, months]); };
const plan = async (kind, scope = {}, requester = ceoId) => (await one("SELECT dset_operation_plan($1, $2::jsonb) AS p", [kind, { ...scope, requester }])).p;
async function prepare(kind, scope = {}, requester = ceoId) {
  const p = await plan(kind, scope, requester);
  const hash = (await one("SELECT dset_plan_hash($1::jsonb) AS h", [p])).h;
  const id = (await one(
    "INSERT INTO data_operations (kind, scope, plan, plan_hash, idempotency_key, requested_by_user_id, requested_by_name) VALUES ($1,$2,$3,$4,gen_random_uuid()::text,$5,'Test') RETURNING id",
    [kind, { ...scope, requester }, p, hash, requester])).id;
  return { id, plan: p };
}
const execute = (id, client = db) => client.query("SELECT dset_operation_execute($1) AS r", [id]).then((r) => r.rows[0].r);
const count = async (table, where = "true", params = []) => (await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).n;
const blockers = (p) => p.blockers.join(" | ");
async function clearProtected() {
  // Start each scenario from empty protected tables (fixtures are synthetic).
  for (const t of ["drivers", "attendance_amendments", "attendance_records", "attendance_sessions", "entitlement_allocations", "entitlement_lots", "leave_requests",
    "employee_personal_details", "legal_holds"]) { await q(`ALTER TABLE ${t} DISABLE TRIGGER USER`); await q(`DELETE FROM ${t}`); await q(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
  await q("ALTER TABLE governance_audit_log DISABLE TRIGGER USER"); await q("UPDATE governance_audit_log SET target_employee_id = NULL"); await q("ALTER TABLE governance_audit_log ENABLE TRIGGER USER");
  await q("DELETE FROM employees");
}

before(async () => {
  temporary = await createTemporaryTestDatabase("dm_hardening");
  const migrated = spawnSync(process.execPath, ["node_modules/node-pg-migrate/bin/node-pg-migrate", "up"], { encoding: "utf8", env: { ...process.env, DATABASE_URL: temporary.url } });
  assert.equal(migrated.status, 0, migrated.stderr);
  db = await connect();
  site = (await one("SELECT id FROM sites LIMIT 1")).id;
  ceoId = await user("ceo@dm.test", "CEO");
  hrId = await user("hr@dm.test", "HR");
});
after(async () => {
  for (const c of clients) await c.end().catch(() => {});
  await temporary?.drop();
});

test("resets cannot bypass missing, inactive or unexpired retention for protected records", async () => {
  await clearProtected();
  await employee("R-1");
  await backup();
  assert.match(blockers(await plan("BUSINESS_RESET")), /employees holds EMPLOYEE_RECORD records and no approved retention policy/);
  assert.doesNotMatch(blockers(await plan("MODULE_RESET", { module: "activity" })), /retention/, "unprotected modules are not affected");
  await policies(1);
  assert.match(blockers(await plan("BUSINESS_RESET")), /inside the approved 1-month retention period/);
  await q("UPDATE retention_policies SET is_active = false WHERE record_type = 'EMPLOYEE_RECORD'");
  assert.match(blockers(await plan("BUSINESS_RESET")), /no approved retention policy/, "an archived policy authorizes nothing");
  await q("UPDATE retention_policies SET is_active = true");
});

test("employee legal holds cover indirectly linked records in resets and purges", async () => {
  await clearProtected(); await policies(1);
  const held = await employee("H-1", "TERMINATED");
  const record = await attendance(held, "2021-03-01");
  const status = (await one("SELECT id FROM attendance_statuses WHERE code = 'ABSENT'")).id;
  await q("INSERT INTO attendance_amendments (record_id, to_status_id, reason, amended_by_user_id) VALUES ($1,$2,'Synthetic amendment',$3)", [record, status, hrId]);
  await q("INSERT INTO legal_holds (scope_type, employee_id, employee_label, reason, placed_by_name) VALUES ('EMPLOYEE',$1,'H-1','Synthetic court matter','Test')", [held]);
  await backup();
  const reset = blockers(await plan("MODULE_RESET", { module: "attendance" }));
  assert.match(reset, /legal hold covers 1 attendance_amendments record/, "amendments are linked through their record");
  assert.match(reset, /legal hold covers 1 attendance_records record/);
  const purge = await plan("RETENTION_PURGE", { recordType: "ATTENDANCE" });
  assert.equal(purge.excluded.legalHold, 1);
  assert.deepEqual(purge.roots, []);
});

test("previews are bound to content, not counts; execution honours a legal hold placed while it waits", async () => {
  await clearProtected(); await policies(1);
  await q(`INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id) VALUES ('SYSTEM','dm.test','GATE_PASS',gen_random_uuid(),'{"v":1}','SENT',$1)`, [site]);
  await backup();
  const op = await prepare("MODULE_RESET", { module: "activity" });
  assert.deepEqual(op.plan.blockers, []);
  await q(`UPDATE notification_outbox SET payload = '{"v":2}'`);
  await assert.rejects(execute(op.id), /changed since the preview/, "same count, different content");

  const emp = await employee("W-1", "TERMINATED");
  await attendance(emp, "2021-04-01");
  await backup();
  const reset = await prepare("MODULE_RESET", { module: "attendance" });
  assert.deepEqual(reset.plan.blockers, []);
  const [holder, runner] = [await connect(), await connect()];
  await holder.query("BEGIN");
  await holder.query("INSERT INTO legal_holds (scope_type, employee_id, employee_label, reason, placed_by_name) VALUES ('EMPLOYEE',$1,'W-1','Placed during execution','Test')", [emp]);
  const pending = execute(reset.id, runner);
  await new Promise((r) => setTimeout(r, 400));
  await holder.query("COMMIT");
  await assert.rejects(pending, /legal hold/, "the executor waited for the hold and then refused");
  assert.equal(await count("attendance_records"), 1);
});

test("administrative and deletion evidence survives a full reset; audit references are annotated", async () => {
  await clearProtected(); await policies(1);
  const emp = await employee("F-1", "TERMINATED");
  await backdate("employees", emp, ["created_at", "updated_at"]);
  await q("INSERT INTO governance_audit_log (actor_user_id, target_employee_id, action, metadata) VALUES ($1,$2,'USER_DETAILS_CHANGED','{}')", [hrId, emp]);
  await q("INSERT INTO governance_audit_log (actor_user_id, action, metadata) VALUES ($1,'DATA_OPERATION_EXECUTED','{}')", [ceoId]);
  const auditBefore = await count("governance_audit_log");
  await backup();
  const full = await prepare("FULL_RESET");
  assert.deepEqual(full.plan.blockers, [], blockers(full.plan));
  await execute(full.id);
  assert.equal(await count("employees"), 0);
  assert.equal(await count("governance_audit_log"), auditBefore, "no audit row is removed");
  const annotated = await one("SELECT target_employee_id, metadata FROM governance_audit_log WHERE action = 'USER_DETAILS_CHANGED'");
  assert.equal(annotated.target_employee_id, null);
  assert.equal(annotated.metadata.purged_target_employee_id, emp);
  assert.equal(annotated.metadata.purgeOperationId, full.id);
  const hr = await one("SELECT is_active FROM users WHERE id = $1", [hrId]);
  assert.equal(hr.is_active, false, "an account named in the audit trail is kept, deactivated");
  assert.ok(await count("purge_evidence", "operation_id = $1", [full.id]) > 0);
  assert.equal(await count("pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid", "NOT t.tgisinternal AND t.tgenabled = 'D'"), 0, "triggers restored");
  await q("UPDATE users SET is_active = true WHERE id = $1", [hrId]);
});

test("delegated authority is bound to scope, confidential-data permissions and account protection", async () => {
  await clearProtected(); await policies(1);
  const it = await user(`it-${Date.now()}@dm.test`, "IT_MANAGER");
  const siteManager = await user(`sm-${Date.now()}@dm.test`, "SITE_MANAGER");
  for (const u of [it, siteManager]) {
    await q("INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, 'GRANT', $2, 'Synthetic delegation' FROM permissions WHERE code IN ('data_management.view','data_management.execute','users.deactivate')", [u, ceoId]);
  }
  const emp = await employee("C-1", "TERMINATED");
  await backdate("employees", emp, ["created_at", "updated_at"]);
  await q("INSERT INTO employee_personal_details (employee_id) VALUES ($1)", [emp]);
  await backup();
  assert.match(blockers(await plan("BUSINESS_RESET", {}, it)), /Deleting employee_personal_details requires the employees.update permission/);
  assert.match(blockers(await plan("MODULE_RESET", { module: "activity" }, siteManager)), /company-wide administration/);
  assert.match(blockers(await plan("RETENTION_PURGE", { recordType: "PROCUREMENT" }, siteManager)), /company-wide administration/);
  const otherIt = await user(`it2-${Date.now()}@dm.test`, "IT_MANAGER");
  await q("UPDATE users SET is_active = false WHERE id = $1", [otherIt]);
  assert.match(blockers(await plan("ACCOUNT_CLEANUP", { userIds: [otherIt] }, it)), /Only a CEO can remove an IT Manager account/);
  const op = await prepare("MODULE_RESET", { module: "activity" });
  await q("UPDATE data_operations SET scope = scope || jsonb_build_object('requester', $2::text) WHERE id = $1", [op.id, it]);
  await assert.rejects(execute(op.id), /not previewed by its requester/);
});

test("the recovery backup must postdate the records in scope", async () => {
  await clearProtected();
  await backup();
  await new Promise((r) => setTimeout(r, 20));
  await q(`INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id) VALUES ('SYSTEM','dm.late','GATE_PASS',gen_random_uuid(),'{}','SENT',$1)`, [site]);
  assert.match(blockers(await plan("MODULE_RESET", { module: "activity" })), /taken before some records in scope/);
  await backup();
  assert.doesNotMatch(blockers(await plan("MODULE_RESET", { module: "activity" })), /backup/);
});

test("record-level purge removes eligible employees with their records and excludes held, referenced or unexpired ones", async () => {
  await clearProtected();
  for (const t of TYPES) await q("DELETE FROM retention_policies WHERE record_type = $1", [t]);
  const a = await employee("P-A", "TERMINATED");
  assert.match(blockers(await plan("RETENTION_PURGE", { recordType: "EMPLOYEE_RECORD" })), /No approved retention policy exists for EMPLOYEE_RECORD/, "fails closed without a policy");
  await policies(1);
  const [b, c, d] = [await employee("P-B", "TERMINATED"), await employee("P-C", "RESIGNED"), await employee("P-D", "TERMINATED")];
  const active = await employee("P-E");
  for (const e of [a, b, c, d, active]) await backdate("employees", e, ["created_at", "updated_at"]);
  await q("INSERT INTO employee_personal_details (employee_id) VALUES ($1)", [a]);
  const oldRecord = await attendance(a, "2021-05-03");
  await attendance(b, new Date().toISOString().slice(0, 10));
  await q("INSERT INTO drivers (site_id, name, phone, created_by_user_id, employee_id) VALUES ($1,'Driver','0300',$2,$3)", [site, hrId, c]);
  await q("INSERT INTO legal_holds (scope_type, employee_id, employee_label, reason, placed_by_name) VALUES ('EMPLOYEE',$1,'P-D','Synthetic matter','Test')", [d]);
  await q("INSERT INTO governance_audit_log (actor_user_id, target_employee_id, action, metadata) VALUES ($1,$2,'USER_DETAILS_CHANGED','{}')", [hrId, a]);
  await backup();

  const op = await prepare("RETENTION_PURGE", { recordType: "EMPLOYEE_RECORD" });
  assert.deepEqual(op.plan.blockers, [], blockers(op.plan));
  assert.deepEqual(op.plan.roots, [a]);
  assert.deepEqual(op.plan.excluded, { legalHold: 1, outsideScope: 0, dependentRetention: 1, stillReferenced: 1 });
  const result = await execute(op.id);
  assert.ok(result.rowsRemoved >= 3);
  assert.equal(await count("employees", "id = $1", [a]), 0);
  assert.equal(await count("employee_personal_details", "employee_id = $1", [a]), 0);
  assert.equal(await count("attendance_records", "id = $1", [oldRecord]), 0);
  assert.equal(await count("employees", "id = ANY($1)", [[b, c, d, active]]), 4);
  const audit = await one("SELECT target_employee_id, metadata FROM governance_audit_log WHERE metadata->>'purged_target_employee_id' = $1", [a]);
  assert.equal(audit.target_employee_id, null);
  const evidence = await one("SELECT retention_policy_id, content_digest FROM purge_evidence WHERE operation_id = $1 AND entity_type = 'employees' AND entity_id = $2", [op.id, a]);
  assert.ok(evidence.retention_policy_id, "evidence names the policy");
  assert.match(evidence.content_digest, /^[0-9a-f]{64}$/);
  await assert.rejects(q("DELETE FROM purge_evidence"), /append-only/);
});

test("leave purge keeps approved leave whose balance ledger still refers to it", async () => {
  await clearProtected(); await policies(1);
  const emp = await employee("L-1");
  const type = (await one("INSERT INTO leave_types (name) VALUES ($1) RETURNING id", [`Synthetic ${Date.now()}`])).id;
  const approved = (await one("INSERT INTO leave_requests (employee_id, start_date, end_date, requested_days, status, leave_type_id) VALUES ($1,'2021-01-04','2021-01-04',1,'APPROVED',$2) RETURNING id", [emp, type])).id;
  const rejected = (await one("INSERT INTO leave_requests (employee_id, start_date, end_date, requested_days, status, leave_type_id) VALUES ($1,'2021-02-01','2021-02-01',1,'REJECTED',$2) RETURNING id", [emp, type])).id;
  const lot = (await one("INSERT INTO entitlement_lots (employee_id, module, amount_units, earned_on, source_type, leave_type_id) VALUES ($1,'LEAVE',2,'2020-12-01','ALLOCATION',$2) RETURNING id", [emp, type])).id;
  await q("ALTER TABLE entitlement_allocations DISABLE TRIGGER USER");
  await q("INSERT INTO entitlement_allocations (lot_id, employee_id, amount_units, request_id, absence_date) VALUES ($1,$2,1,$3,'2021-01-04')", [lot, emp, approved]);
  await q("ALTER TABLE entitlement_allocations ENABLE TRIGGER USER");
  for (const id of [approved, rejected]) await backdate("leave_requests", id, ["created_at", "updated_at"]);
  await backup();
  const op = await prepare("RETENTION_PURGE", { recordType: "LEAVE" });
  assert.deepEqual(op.plan.roots, [rejected]);
  assert.equal(op.plan.excluded.stillReferenced, 1);
  await execute(op.id);
  assert.equal(await count("leave_requests", "id = $1", [rejected]), 0);
  assert.equal(await count("leave_requests", "id = $1", [approved]), 1);
});

test("gate-pass purge removes passes whose photos refer back to their own files (reference cycle)", async () => {
  await clearProtected(); await policies(1);
  const dept = (await one("SELECT id FROM departments WHERE site_id = $1 LIMIT 1", [site])).id;
  const pass = (await one(`INSERT INTO gate_passes (gate_pass_number, issuing_department_id, requested_by, destination, driver_name, driver_phone, vehicle_registration, purpose, created_by_user_id, site_id, status, cancelled_by_user_id, cancelled_at, cancellation_reason)
    VALUES ($1,$2,'Req','Dest','Driver','0300','LEA-1',(SELECT code FROM gate_pass_purposes LIMIT 1),$3,$4,'CANCELLED',$3,now(),'Synthetic') RETURNING id`, [`GP-DM-${Date.now()}`, dept, hrId, site])).id;
  const file = (await one("INSERT INTO gate_pass_files (gate_pass_id, file_type, storage_key, mime_type, size_bytes, checksum_sha256, created_by_user_id) VALUES ($1,'DEPARTURE_PHOTO','gp/dm-test.jpg','image/jpeg',10,repeat('a',64),$2) RETURNING id", [pass, hrId])).id;
  await q("ALTER TABLE gate_passes DISABLE TRIGGER USER");
  await q("UPDATE gate_passes SET departure_photo_file_id = $2, created_at = now() - interval '2 years', updated_at = now() - interval '2 years' WHERE id = $1", [pass, file]);
  await q("ALTER TABLE gate_passes ENABLE TRIGGER USER");
  await backup();
  const op = await prepare("RETENTION_PURGE", { recordType: "GATE_PASS" });
  assert.deepEqual(op.plan.roots, [pass], blockers(op.plan));
  const result = await execute(op.id);
  assert.equal(result.filesToRemove, 1, "the photo file is queued for storage removal");
  assert.equal(await count("gate_passes", "id = $1", [pass]), 0);
  assert.equal(await count("gate_pass_files", "id = $1", [file]), 0);
});
