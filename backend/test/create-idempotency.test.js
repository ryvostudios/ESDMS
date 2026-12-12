import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, buildCreatePayload } from "./gate-pass-helpers.js";

// Phase 9.1 (A-4): a create that committed must never become a second draft
// when the user retries, whether the first response was lost or failed after
// the commit. Covers Gate Pass and Material Demand creation.
let server, users, tokens = {}, catalogEntry, uomId;
const gp = (who = "teamLead") => buildCreatePayload({ issuingDepartmentId: who === "other" ? users.departmentB : users.departmentA });

async function post(path, token, body, key) {
  const headers = { Origin: "http://localhost:5173", "Content-Type": "application/json", Cookie: token };
  if (key !== undefined) headers["Idempotency-Key"] = key;
  const response = await fetch(`${server.baseUrl}/api/v1${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const gatePassId = (r) => r.body?.data?.id;
const demandId = (r) => r.body?.data?.demand?.id;
const rowsWithKey = async (table, key) => (await pool.query(`SELECT id, created_by_user_id FROM ${table} WHERE client_request_id = $1`, [key])).rows;

// Makes the next pooled query whose SQL contains `marker` fail once: a fault
// immediately after the create transaction has committed.
function failNextQuery(marker) {
  const connect = pool.connect.bind(pool);
  let armed = true;
  pool.connect = (...args) => {
    // pool.query() checks out with a callback: leave that path untouched.
    if (typeof args[0] === "function") return connect(...args);
    return wrap(connect());
  };
  async function wrap(pending) {
    const client = await pending;
    const query = client.query;
    client.query = function patched(text, ...rest) {
      if (armed && typeof text === "string" && text.includes(marker)) {
        armed = false;
        return Promise.reject(new Error("synthetic failure after commit"));
      }
      return query.call(this, text, ...rest);
    };
    const release = client.release.bind(client);
    client.release = (...r) => { client.query = query; return release(...r); };
    return client;
  }
  return () => { pool.connect = connect; };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  for (const [k, e] of Object.entries({ teamLead: "teamlead", other: "teamlead2", ceo: "ceo" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
  uomId = (await apiRequest(server.baseUrl, "GET", "/api/v1/material-catalog/units-of-measure", { token: tokens.ceo })).body.data[0].id;
  const entry = await apiRequest(server.baseUrl, "POST", "/api/v1/material-catalog", {
    token: tokens.teamLead, body: { newItem: { name: `Idempotency item ${Date.now()}` }, defaultUomId: uomId } });
  assert.equal(entry.status, 201, JSON.stringify(entry.body));
  catalogEntry = entry.body.data.id;
});

after(async () => {
  await server.close();
  await pool.end();
});

test("gate pass: a retry with the same key returns the same draft; different submissions stay distinct", async () => {
  const key = crypto.randomUUID();
  const first = await post("/gate-passes", tokens.teamLead, gp(), key);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const retry = await post("/gate-passes", tokens.teamLead, gp(), key);
  assert.equal(retry.status, 200);
  assert.equal(gatePassId(retry), gatePassId(first));
  assert.equal(retry.body.data.gatePassNumber ?? retry.body.data.number, first.body.data.gatePassNumber ?? first.body.data.number);
  assert.equal((await rowsWithKey("gate_passes", key)).length, 1);

  const other = await post("/gate-passes", tokens.teamLead, gp(), crypto.randomUUID());
  assert.equal(other.status, 201);
  assert.notEqual(gatePassId(other), gatePassId(first), "a new key is a new submission");
  const a = await post("/gate-passes", tokens.teamLead, gp());
  const b = await post("/gate-passes", tokens.teamLead, gp());
  assert.equal(a.status, 201); assert.equal(b.status, 201);
  assert.notEqual(gatePassId(a), gatePassId(b), "requests without a key behave as before");
  assert.equal((await post("/gate-passes", tokens.teamLead, gp(), "not-a-uuid")).status, 400);
});

test("gate pass: concurrent identical submissions create one draft", async () => {
  const key = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 4 }, () => post("/gate-passes", tokens.teamLead, gp(), key)));
  for (const r of results) assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(new Set(results.map(gatePassId)).size, 1);
  assert.equal((await rowsWithKey("gate_passes", key)).length, 1);
});

test("gate pass: a failure right after the commit is recovered by retrying, without a duplicate", async () => {
  const key = crypto.randomUUID();
  const restore = failNextQuery("FROM gate_pass_audit_log al");
  let failed;
  try { failed = await post("/gate-passes", tokens.teamLead, gp(), key); } finally { restore(); }
  assert.equal(failed.status, 500, "the user saw an error");
  const rows = await rowsWithKey("gate_passes", key);
  assert.equal(rows.length, 1, "but the draft was committed");
  const retry = await post("/gate-passes", tokens.teamLead, gp(), key);
  assert.equal(retry.status, 200);
  assert.equal(gatePassId(retry), rows[0].id);
  assert.equal((await rowsWithKey("gate_passes", key)).length, 1);
});

test("gate pass: a lost response followed by a retry yields exactly one draft", async () => {
  const key = crypto.randomUUID();
  const controller = new AbortController();
  const lost = fetch(`${server.baseUrl}/api/v1/gate-passes`, {
    method: "POST", signal: controller.signal,
    headers: { Origin: "http://localhost:5173", "Content-Type": "application/json", Cookie: tokens.teamLead, "Idempotency-Key": key },
    body: JSON.stringify(gp()),
  }).catch(() => null);
  setTimeout(() => controller.abort(), 5);
  await lost;
  // Whatever the server managed before the client went away, wait for it.
  for (let i = 0; i < 40 && !(await rowsWithKey("gate_passes", key)).length; i++) await new Promise((r) => setTimeout(r, 25));
  const retry = await post("/gate-passes", tokens.teamLead, gp(), key);
  assert.ok([200, 201].includes(retry.status));
  const rows = await rowsWithKey("gate_passes", key);
  assert.equal(rows.length, 1);
  assert.equal(gatePassId(retry), rows[0].id);
});

test("gate pass: another user's key never returns that user's draft", async () => {
  const key = crypto.randomUUID();
  const mine = await post("/gate-passes", tokens.teamLead, gp(), key);
  assert.equal(mine.status, 201);
  const theirs = await post("/gate-passes", tokens.other, gp("other"), key);
  assert.equal(theirs.status, 201, "the same key from another user is that user's own new submission");
  assert.notEqual(gatePassId(theirs), gatePassId(mine));
  const rows = await rowsWithKey("gate_passes", key);
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((r) => r.created_by_user_id)).size, 2);
  assert.equal((await apiRequest(server.baseUrl, "GET", `/api/v1/gate-passes/${gatePassId(mine)}`, { token: tokens.other })).status, 404);
});

test("material demand: retry, concurrency, post-commit failure and cross-user keys", async () => {
  const body = { lines: [{ catalogEntryId: catalogEntry, quantity: 3 }] };
  const key = crypto.randomUUID();
  const first = await post("/demands", tokens.teamLead, body, key);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const retry = await post("/demands", tokens.teamLead, body, key);
  assert.equal(retry.status, 200);
  assert.equal(demandId(retry), demandId(first));
  assert.equal((await rowsWithKey("material_demands", key)).length, 1);

  const concurrentKey = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 3 }, () => post("/demands", tokens.teamLead, body, concurrentKey)));
  for (const r of results) assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(new Set(results.map(demandId)).size, 1);
  assert.equal((await rowsWithKey("material_demands", concurrentKey)).length, 1);

  const faultKey = crypto.randomUUID();
  const restore = failNextQuery("FROM material_demand_audit_log al");
  let failed;
  try { failed = await post("/demands", tokens.teamLead, body, faultKey); } finally { restore(); }
  assert.equal(failed.status, 500);
  const committed = await rowsWithKey("material_demands", faultKey);
  assert.equal(committed.length, 1);
  const recovered = await post("/demands", tokens.teamLead, body, faultKey);
  assert.equal(recovered.status, 200);
  assert.equal(demandId(recovered), committed[0].id);

  const otherEntry = await apiRequest(server.baseUrl, "POST", "/api/v1/material-catalog", {
    token: tokens.other, body: { newItem: { name: `Idempotency other ${Date.now()}` }, defaultUomId: uomId } });
  const theirs = await post("/demands", tokens.other, { lines: [{ catalogEntryId: otherEntry.body.data.id, quantity: 1 }] }, key);
  assert.equal(theirs.status, 201);
  assert.notEqual(demandId(theirs), demandId(first));
});
