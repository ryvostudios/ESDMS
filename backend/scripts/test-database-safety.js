import pg from "pg";

// Test-database identity rules, shared by the test runner and by tests that
// need their own temporary database (test/support/temporary-database.js).
// Isolation is proven by what the cluster CONTAINS, never by its port: the
// URL must name a local test database, and the cluster must host nothing but
// test databases. The shared Homebrew cluster, development, staging and
// production all fail the second check.
export const TEST_DATABASE_NAME = /^(?:eset_test|esdms_test_[a-z0-9_]+)$/;

export function parseSafeDatabaseUrl(raw) {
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
  if (!TEST_DATABASE_NAME.test(name)) {
    throw new Error(`Refusing test database workflow: unsafe database name "${name}".`);
  }
  return { url, name };
}

// Checks the server behind an already-open connection, so the check and the
// statements that follow it run against the same server.
export async function assertDedicatedTestClusterClient(client) {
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
}

// The suite drops and recreates the cluster-wide esdms_runtime role, so it must
// own its cluster: any non-test database there could belong to another project.
export async function assertDedicatedTestCluster(url) {
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await assertDedicatedTestClusterClient(client);
  } finally {
    await client.end();
  }
}
