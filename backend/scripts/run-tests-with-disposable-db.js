import "dotenv/config";
import crypto from "node:crypto";
import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import pg from "pg";

const { Client } = pg;
const mode = process.env.ESDMS_TEST_DATABASE_MODE || "disposable";

function parseSafeDatabaseUrl(raw) {
  if (!raw) throw new Error("A test database URL is required.");
  let url;
  let name;
  try {
    url = new URL(raw);
    name = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error("Refusing test database workflow: invalid database URL.");
  }
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("Refusing test database workflow: use a PostgreSQL URL without query parameters or fragments.");
  }
  if (!new Set(["localhost", "127.0.0.1", "[::1]"]).has(url.hostname)) {
    throw new Error("Refusing test database workflow: database host must be local.");
  }
  if (!/^(?:eset_test|esdms_test_[a-z0-9_]+)$/.test(name)) {
    throw new Error(`Refusing test database workflow: unsafe database name "${name}".`);
  }
  return { url, name };
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: process.cwd(), env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${signal || code}).`));
    });
  });
}

async function testFiles() {
  const entries = await readdir(new URL("../test", import.meta.url));
  return entries.filter((name) => name.endsWith(".test.js")).sort().map((name) => `test/${name}`);
}

// The suite drops and recreates the cluster-wide esdms_runtime role, so it must
// own its cluster: any non-test database there could belong to another project.
async function assertDedicatedTestCluster(url) {
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT datname FROM pg_database
        WHERE NOT datistemplate AND datname <> 'postgres'
          AND datname !~ '^(eset_test|esdms_test_[a-z0-9_]+)$'
        ORDER BY 1`,
    );
    if (rows.length) {
      throw new Error(
        `Refusing test database workflow: the cluster also hosts non-test databases (${rows.map((r) => r.datname).join(", ")}). `
          + "Use a dedicated test cluster (ops/local-postgres/cluster.sh test).",
      );
    }
  } finally {
    await client.end();
  }
}

async function main() {
  if (mode !== "disposable" && mode !== "provided") {
    throw new Error('Unknown ESDMS_TEST_DATABASE_MODE.');
  }
  // Provided mode runs tests against DATABASE_URL itself. An admin URL is
  // only used when creating a disposable database on its own cluster.
  const source = parseSafeDatabaseUrl(mode === "provided"
    ? process.env.DATABASE_URL
    : process.env.TEST_DATABASE_ADMIN_URL || process.env.DATABASE_URL);
  await assertDedicatedTestCluster(source.url);

  if (mode === "provided") {
    const args = process.argv.slice(2);
    await run(process.execPath, ["--test", "--test-concurrency=1", ...(args.length ? args : await testFiles())], {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: source.url.toString(),
    });
    return;
  }
  const databaseName = `esdms_test_${Date.now()}_${process.pid}_${crypto.randomBytes(4).toString("hex")}`;
  const adminUrl = new URL(source.url);
  // Connect to the known-safe existing test database to create its disposable sibling.
  const admin = new Client({ connectionString: adminUrl.toString() });
  const targetUrl = new URL(source.url);
  targetUrl.pathname = `/${databaseName}`;
  const childEnv = { ...process.env, NODE_ENV: "test", DATABASE_URL: targetUrl.toString() };

  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await run(process.execPath, ["node_modules/node-pg-migrate/bin/node-pg-migrate", "up"], childEnv);
    const args = process.argv.slice(2);
    await run(process.execPath, ["--test", "--test-concurrency=1", ...(args.length ? args : await testFiles())], childEnv);
  } finally {
    if (created) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin.end();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
