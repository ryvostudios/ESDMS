import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";

let server, tokens;
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });

before(async () => {
  server = await startTestServer();
  await seedUsers();
  tokens = {};
  for (const [key, email] of Object.entries({ ceo: "ceo", hr: "hr", employee: "employee" })) tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`);
});
after(async () => {
  await pool.query("UPDATE cms_settings SET value = '' WHERE key = 'maintenance.notice'");
  await pool.query("DELETE FROM notification_outbox WHERE event_type = 'overview.test'");
  await server.close();
  await pool.end();
});

test("the System Overview reports real state and honest warnings, never invented health", async () => {
  for (const token of [tokens.hr, tokens.employee]) assert.equal((await call(token, "GET", "/cms/overview")).status, 403);
  await pool.query(
    `INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id, attempts)
     VALUES ('SYSTEM', 'overview.test', 'GATE_PASS', gen_random_uuid(), '{}'::jsonb, 'FAILED', (SELECT id FROM sites LIMIT 1), 5)`,
  );
  const response = await call(tokens.ceo, "GET", "/cms/overview");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const data = response.body.data;
  assert.equal(typeof data.database.ready, "boolean");
  assert.equal(data.database.latestMigration, "1787447000000_notifications-actions-announcements");
  assert.equal(data.backups.status, "not_implemented");
  assert.equal(data.storage.verified, false, "storage connectivity is not claimed");
  assert.ok(data.notifications.queue.some((row) => row.channel === "SYSTEM" && row.status === "FAILED" && row.n >= 1));
  assert.ok(data.warnings.some((w) => /background job\(s\) failed/.test(w.text)));
  assert.ok(data.warnings.some((w) => /Backup & Recovery is not implemented/.test(w.text)));
  const counted = Object.values(data.modules.counts).reduce((sum, n) => sum + n, 0);
  assert.equal(counted, data.modules.total);
  assert.ok(Array.isArray(data.securityEvents), "CEO holds cms.audit.view");
  assert.ok(!JSON.stringify(data).match(/password_hash|secret_sealed|token_hash|SECURITY_MASTER_KEY=/));
});

test("a company-wide maintenance notice is plain, audited CMS content that the public endpoint shows", async () => {
  const rows = (await call(tokens.ceo, "GET", "/cms/settings/content")).body.data;
  const notice = rows.find((row) => row.key === "maintenance.notice");
  assert.ok(notice);
  assert.equal((await call(tokens.ceo, "PATCH", "/cms/settings/maintenance.notice", { value: "<b>x</b>", revision: notice.revision })).status, 400, "no markup");
  const saved = await call(tokens.ceo, "PATCH", "/cms/settings/maintenance.notice", { value: "Planned maintenance Friday 22:00-23:00.", revision: notice.revision });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const publicContent = await call(null, "GET", "/cms/public-content");
  assert.equal(publicContent.body.data["maintenance.notice"], "Planned maintenance Friday 22:00-23:00.");
});
