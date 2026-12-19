import "dotenv/config";
import crypto from "node:crypto";
import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import pg from "pg";
import { assertDedicatedTestCluster, parseSafeDatabaseUrl } from "./test-database-safety.js";

const { Client } = pg;
const mode = process.env.ESDMS_TEST_DATABASE_MODE || "disposable";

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
