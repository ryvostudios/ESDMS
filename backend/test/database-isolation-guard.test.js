import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Regression guard (CI remediation, 2026-12-12). A test once connected to
// postgresql://localhost:5432 directly, i.e. whatever cluster listened there
// (on a developer machine, the shared Homebrew cluster), creating and dropping
// a database on every run. Tests and scripts must reach PostgreSQL only
// through the runner's identity-checked DATABASE_URL, and create databases
// only through test/support/temporary-database.js or the reviewed places below.
const backend = path.resolve(import.meta.dirname, "..");
const roots = ["test", "scripts"];
const files = roots.flatMap((root) => walk(path.join(backend, root))).filter((f) => /\.(m?js)$/.test(f));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? (e.name === "node_modules" ? [] : walk(full)) : [full];
  });
}
const rel = (f) => path.relative(backend, f);

// Literal URLs that are only parsed or refused, never connected to.
const URL_LITERALS_REVIEWED = new Map([
  ["test/config-validation.test.js", "configuration parsing in child processes that never query"],
  ["test/release-database.test.js", "argument validation; port 9 is never connected"],
  ["test/operational-data-reset.test.js", "refusal cases rejected before any connection"],
  ["test/disposable-db-guard.test.js", "runner refusal cases rejected before any connection"],
  ["test/browser/cms-foundation.test.mjs", "a string the page must NOT display"],
  ["test/backup.test.js", "restore-guard refusal URLs, each rejected before any connection"],
  ["test/database-pool-recovery.test.js", "synthetic URLs never connected: database.invalid, a mocked port-9 query, and log-redaction strings"],
  ["test/database-isolation-guard.test.js", "this guard's own patterns"],
]);
// Places allowed to create or drop databases, each after identity checks.
const DATABASE_DDL_REVIEWED = new Set([
  "scripts/run-tests-with-disposable-db.js",
  "test/support/temporary-database.js",
  "test/backup.test.js", // restore targets must be named esdms_restore*; created on the checked cluster
  "test/database-isolation-guard.test.js",
]);

test("no test or script hard-codes a PostgreSQL connection URL outside reviewed validation fixtures", () => {
  const offenders = files.filter((f) => /postgres(?:ql)?:\/\/(?!\$\{)/.test(fs.readFileSync(f, "utf8")) && !URL_LITERALS_REVIEWED.has(rel(f)));
  assert.deepEqual(offenders.map(rel), [], "use DATABASE_URL from the runner, or test/support/temporary-database.js");
});

test("databases are created or dropped only by the runner, the temporary-database helper or reviewed tests", () => {
  const offenders = files.filter((f) => /\b(CREATE|DROP)\s+DATABASE\b/i.test(fs.readFileSync(f, "utf8")) && !DATABASE_DDL_REVIEWED.has(rel(f)));
  assert.deepEqual(offenders.map(rel), []);
});

test("connections are never built from a literal connection string", () => {
  const literal = /connectionString:\s*["'`]postgres/;
  const offenders = files.filter((f) => literal.test(fs.readFileSync(f, "utf8")) && rel(f) !== "test/database-isolation-guard.test.js");
  assert.deepEqual(offenders.map(rel), []);
});
