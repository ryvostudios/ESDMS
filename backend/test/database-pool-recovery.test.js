import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pool, { checkDatabaseConnection } from "../src/config/database.js";
import healthRouter from "../src/routes/health.routes.js";
import { spawnSync } from "node:child_process";

// Use the real pg-pool eviction/replacement and application error listener.
// Only the wire client is simulated; no existing database is touched.
class InterruptedClient extends EventEmitter {
  static unavailable = false;
  static interruptQuery = false;
  static created = [];
  constructor() {
    super();
    this._queryable = true;
    this._ending = false;
    this.closed = false;
    InterruptedClient.created.push(this);
  }
  connect(callback) {
    queueMicrotask(() => callback(InterruptedClient.unavailable
      ? Object.assign(new Error("synthetic private connection text"), { code: "ECONNREFUSED" })
      : null));
  }
  query(_sql, _params, callback) {
    queueMicrotask(() => {
      if (InterruptedClient.interruptQuery) {
        InterruptedClient.interruptQuery = false;
        this.emit("error", Object.assign(new Error("synthetic interrupted query"), { code: "ECONNRESET" }));
        return;
      }
      callback(null, { rows: [{ current_time: "synthetic healthy connection" }] });
    });
  }
  end(callback) {
    this.closed = true;
    queueMicrotask(() => { this.emit("end"); callback?.(); });
  }
}
const originalClient = pool.Client;
pool.Client = InterruptedClient;
beforeEach(async () => { await checkDatabaseConnection(); });
after(async () => { await pool.end(); pool.Client = originalClient; });

function captureErrors(t) {
  const lines = [];
  t.mock.method(console, "error", (...args) => lines.push(args));
  return lines;
}

function dropIdle(error) {
  const client = InterruptedClient.created.at(-1);
  assert.equal(pool.idleCount, 1);
  // Exercise pg-pool's idle-client listener, not just pool.emit('error').
  assert.doesNotThrow(() => client.emit("error", error));
  assert.equal(client.closed, true);
  assert.equal(pool.totalCount, 0);
  assert.equal(pool.idleCount, 0);
}

test("repeated idle ECONNABORTED errors are handled and later probes get fresh clients", async (t) => {
  const logs = captureErrors(t);
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(await checkDatabaseConnection(), { current_time: "synthetic healthy connection" });
    dropIdle(Object.assign(new Error("synthetic interrupted connection"), { code: "ECONNABORTED" }));
    assert.equal(pool.ending, false);
  }
  assert.equal(logs.length, 3);
  assert.deepEqual(await checkDatabaseConnection(), { current_time: "synthetic healthy connection" });
  assert.equal(pool.idleCount, 1);
});

test("idle-error logs contain no driver fields, client, URL or credential material", async (t) => {
  const logs = captureErrors(t);
  const secret = "SYNTHETIC_DATABASE_SECRET";
  const error = Object.assign(new Error(`${secret}\npostgresql://user:${secret}@private.invalid/db`), {
    name: secret, detail: secret, stack: secret, code: secret, password: secret,
  });
  const client = InterruptedClient.created.at(-1);
  client.connectionParameters = { password: secret, connectionString: secret };
  dropIdle(error);
  assert.deepEqual(logs, [["[database-pool-error] Idle PostgreSQL connection failed; discarded by pool."]]);
  assert.ok(!JSON.stringify(logs).includes(secret));

  await checkDatabaseConnection();
  const hostileError = new Error();
  for (const field of ["name", "message", "stack", "code", "detail"]) {
    Object.defineProperty(hostileError, field, { get() { throw new Error("must not inspect driver fields"); } });
  }
  dropIdle(hostileError);
  assert.equal(logs.length, 2);
});

test("outages still reject dependency probes and readiness fails closed, then connections recover", async (t) => {
  captureErrors(t);
  dropIdle(new Error("synthetic outage starts"));
  InterruptedClient.unavailable = true;
  try {
    await assert.rejects(checkDatabaseConnection(), { code: "ECONNREFUSED" });
    // Invoke the actual Express handler without opening a listening socket.
    const route = healthRouter.stack.find((entry) => entry.route?.path === "/ready").route;
    let status, body;
    const response = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
    await route.stack[0].handle({}, response);
    assert.equal(status, 503);
    assert.equal(body.data.ready, false);
    assert.equal(body.data.runtimeProvisioningCompatible, false);
    assert.ok(!JSON.stringify(body).includes("synthetic private connection text"));
  } finally {
    InterruptedClient.unavailable = false;
  }
  assert.deepEqual(await checkDatabaseConnection(), { current_time: "synthetic healthy connection" });
});

test("interrupted in-flight queries reject without automatic replay, then the pool recovers", async () => {
  const before = InterruptedClient.created.length;
  InterruptedClient.interruptQuery = true;
  await assert.rejects(checkDatabaseConnection(), { code: "ECONNRESET" });
  assert.equal(InterruptedClient.created.length, before, "in-flight work must not be replayed");
  assert.equal(pool.totalCount, 0);
  assert.deepEqual(await checkDatabaseConnection(), { current_time: "synthetic healthy connection" });
  assert.equal(InterruptedClient.created.length, before + 1);
});

test("production installs the listener before use and retains verified TLS and pool limits", () => {
  const script = `
    import assert from 'node:assert/strict';
    import pool from './src/config/database.js';
    assert.deepEqual(pool.options.ssl, { rejectUnauthorized: true });
    assert.equal(pool.options.max, 3);
    assert.equal(pool.options.connectionTimeoutMillis, 2500);
    assert.equal(pool.options.options, '-c TimeZone=Asia/Karachi');
    assert.doesNotThrow(() => pool.emit('error', new Error('SYNTHETIC_SECRET'), { password: 'SYNTHETIC_SECRET' }));
    assert.equal(pool.ending, false);
    await pool.end();
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 5000,
    env: { ...process.env, DOTENV_CONFIG_PATH: "/dev/null", NODE_ENV: "production",
      DATABASE_URL: "postgresql://synthetic:synthetic@database.invalid/esdms_test_pool",
      JWT_SECRET: "synthetic-test-only-secret-with-at-least-32-characters", HOST: "0.0.0.0",
      FRONTEND_ORIGIN: "https://app.esdms.example.com", APP_PUBLIC_URL: "https://app.esdms.example.com",
      API_PUBLIC_URL: "https://api.esdms.example.com", TRUST_PROXY_HOPS: "1",
      STORAGE_PROVIDER: "local-single-instance-accepted-risk", APP_TIMEZONE: "Asia/Karachi",
      DATABASE_POOL_MAX: "3", DATABASE_CONNECTION_TIMEOUT_MS: "2500" },
  });
  assert.equal(result.status, 0, "production pool setup must remain valid");
  assert.ok(!result.stderr.includes("SYNTHETIC_SECRET"));
  assert.equal(result.stderr.trim(), "[database-pool-error] Idle PostgreSQL connection failed; discarded by pool.");
});

test("startup still fails on a database outage without logging driver error fields", () => {
  const databaseModule = new URL("../src/config/database.js", import.meta.url).href;
  const preload = `import pool from ${JSON.stringify(databaseModule)};
    pool.query = async () => { throw Object.assign(new Error('SYNTHETIC_SECRET'), { name: 'SYNTHETIC_SECRET' }); };`;
  const result = spawnSync(process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, "src/server.js"], {
      cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 10000,
      env: { ...process.env, DOTENV_CONFIG_PATH: "/dev/null", NODE_ENV: "test",
        DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:9/esdms_test_pool",
        JWT_SECRET: "synthetic-test-only-secret-with-at-least-32-characters",
        FRONTEND_ORIGIN: "http://localhost:5173", STORAGE_PROVIDER: "local" },
    });
  assert.equal(result.status, 1, "startup must still refuse an unreachable database");
  assert.equal(result.stderr.trim(), "Failed to connect to PostgreSQL.");
  assert.ok(!result.stdout.includes("SYNTHETIC_SECRET"));
});
