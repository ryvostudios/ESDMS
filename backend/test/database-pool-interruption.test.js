import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import pg from "pg";
import pool, { checkDatabaseConnection } from "../src/config/database.js";
import { parseSafeDatabaseUrl, assertDedicatedTestClusterClient } from "../scripts/test-database-safety.js";

// Real backend termination, only on a proven disposable test cluster.
// Never aim interruption tests at training, recovery, Homebrew or hosted DBs.
let admin;
before(async () => {
  const { url } = parseSafeDatabaseUrl(process.env.DATABASE_URL);
  admin = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000 });
  await admin.connect();
  await assertDedicatedTestClusterClient(admin);
});
after(async () => { await pool.end(); await admin?.end(); });

test("terminating an idle PostgreSQL backend does not crash the pool and later probes reconnect", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  for (let i = 0; i < 2; i += 1) {
    const client = await pool.connect();
    const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    client.release();
    const interrupted = once(pool, "error", { signal: AbortSignal.timeout(5000) });
    assert.equal((await admin.query("SELECT pg_terminate_backend($1) AS terminated", [pid])).rows[0].terminated, true);
    const [error, discarded] = await interrupted;
    assert.ok(error);
    assert.equal(discarded.processID, pid);
    assert.equal(pool.ending, false);
    await checkDatabaseConnection();
    const recovered = await pool.query("SELECT pg_backend_pid() AS pid");
    assert.notEqual(recovered.rows[0].pid, pid);
    assert.equal(pool.idleCount, pool.totalCount);
  }
  assert.equal(logs.length, 2);
  for (const line of logs) assert.deepEqual(line, ["[database-pool-error] Idle PostgreSQL connection failed; discarded by pool."]);
});

test("terminating a backend during a query rejects that query and a later probe reconnects", async () => {
  // Checkout temporarily to identify exactly OUR backend, then return it.
  const client = await pool.connect();
  const pid = client.processID;
  client.release();
  const started = once(pool, "acquire", { signal: AbortSignal.timeout(5000) });
  // Attach the rejection handler immediately, before termination is sent.
  const outcome = pool.query("SELECT pg_sleep(30)").then(() => null, (error) => error);
  const [acquired] = await started;
  assert.equal(acquired.processID, pid);
  await admin.query("SELECT pg_terminate_backend($1)", [pid]);
  assert.ok(await outcome, "interrupted work must reject, not replay");
  await checkDatabaseConnection();
  assert.notEqual((await pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid, pid);
});
