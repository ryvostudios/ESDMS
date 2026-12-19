#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";

// One-time designation of the FIRST IT Manager (docs/v2/DECISIONS.md V2-ADR-007).
// Afterwards, IT authority is only granted through the CEO-approved workflow
// in System Administration → IT Manager Authority.
//
//   IT_MANAGER_EMAIL=it.lead@company.example \
//   ESDMS_ORIGINAL_CEO_EMAIL=ceo@company.example \
//   npm run user:bootstrap-it-manager -- --confirm=it.lead@company.example
//
// Refuses when any IT Manager already exists, when the target is not an
// active non-CEO login, or without the exact confirmation. The grant is
// audited as performed on behalf of the permanent original CEO, and the
// target's existing sessions are revoked.

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const email = process.env.IT_MANAGER_EMAIL?.trim().toLowerCase();
const ceoEmail = process.env.ESDMS_ORIGINAL_CEO_EMAIL?.trim().toLowerCase();
const confirm = process.argv.find((arg) => arg.startsWith("--confirm="))?.slice("--confirm=".length).trim().toLowerCase();
if (!email || !ceoEmail) fail("IT_MANAGER_EMAIL and ESDMS_ORIGINAL_CEO_EMAIL are required.");
if (confirm !== email) fail("Confirm by repeating the target email: --confirm=<IT_MANAGER_EMAIL>.");
if (!process.env.DATABASE_URL) fail("DATABASE_URL is required.");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('esdms.it_authority_bootstrap'))");
  const existing = await client.query("SELECT count(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'IT_MANAGER'");
  if (existing.rows[0].n > 0) throw new Error("An IT Manager already exists; use the CEO approval workflow instead.");
  const ceo = await client.query(
    "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = $1 AND r.name = 'CEO' AND u.is_active",
    [ceoEmail],
  );
  if (!ceo.rowCount) throw new Error("ESDMS_ORIGINAL_CEO_EMAIL does not identify an active CEO.");
  const target = await client.query(
    "SELECT u.id, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = $1 AND u.is_active FOR UPDATE OF u",
    [email],
  );
  if (!target.rowCount) throw new Error("IT_MANAGER_EMAIL does not identify an active login.");
  if (target.rows[0].role === "CEO") throw new Error("The CEO account cannot become the IT Manager.");
  await client.query(
    "UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'IT_MANAGER'), session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
    [target.rows[0].id],
  );
  await client.query(
    `INSERT INTO governance_audit_log (actor_user_id, target_user_id, action, metadata)
     VALUES ($1, $2, 'IT_AUTHORITY_GRANTED', $3::jsonb)`,
    [ceo.rows[0].id, target.rows[0].id, JSON.stringify({ via: "bootstrap-script", previousRole: target.rows[0].role })],
  );
  await client.query("COMMIT");
  process.stdout.write(`IT Manager authority granted to ${email}. Their existing sessions were signed out.\n`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  fail(error.message);
} finally {
  await client.end();
}
