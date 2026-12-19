import crypto from "node:crypto";
import pg from "pg";
import { assertDedicatedTestClusterClient, parseSafeDatabaseUrl } from "../../scripts/test-database-safety.js";

// A uniquely named temporary database on the SAME isolated test cluster as
// the runner's DATABASE_URL (local dedicated cluster, or CI's ephemeral
// PostgreSQL service). Fails closed: the URL must name a local test database,
// and the cluster must host only test databases, checked on the very
// connection that then creates and later drops the database. Only the
// database this call created is ever dropped.
export async function createTemporaryTestDatabase(label) {
  if (!/^[a-z0-9_]{1,24}$/.test(label)) throw new Error("Temporary database label must be [a-z0-9_]{1,24}.");
  const { url } = parseSafeDatabaseUrl(process.env.DATABASE_URL);
  const name = `esdms_test_${label}_${Date.now()}_${process.pid}_${crypto.randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  let created = false;
  try {
    await assertDedicatedTestClusterClient(admin);
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
  } catch (error) {
    await admin.end();
    throw error;
  }
  const target = new URL(url);
  target.pathname = `/${name}`;
  return {
    name,
    url: target.toString(),
    async drop() {
      try {
        if (created) {
          await assertDedicatedTestClusterClient(admin);
          await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
          created = false;
        }
      } finally {
        await admin.end();
      }
    },
  };
}
