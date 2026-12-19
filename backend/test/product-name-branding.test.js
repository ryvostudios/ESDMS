import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pool from "../src/config/database.js";
import { startTestServer } from "./setup.js";
import { effectiveSettingValue, PRODUCT_NAME } from "../src/modules/cms/cms.service.js";
import { DEFAULT_BRANDING } from "../src/shared/documents/branding.js";
import { pushText } from "../src/shared/notifications/registry.js";

// Branding-only rename to "D-SET". The migrations still seed the former name into
// cms_settings; those historical seeds must not override the new product name.
let server;
before(async () => { server = await startTestServer(); });
after(async () => { await server.close(); await pool.end(); });

test("historical seeded names resolve to D-SET; deliberate customizations are kept", () => {
  assert.deepEqual(PRODUCT_NAME, { "company.display_name": "D-SET", "company.short_name": "D-SET" });
  assert.equal(effectiveSettingValue("company.display_name", "E-Set Digital Management System"), "D-SET");
  assert.equal(effectiveSettingValue("company.short_name", "E-Set DMS"), "D-SET");
  assert.equal(effectiveSettingValue("company.display_name", "Harbor Operations Portal"), "Harbor Operations Portal");
  assert.equal(effectiveSettingValue("company.short_name", "HOP"), "HOP");
  // Capitalization correction: a stored "D-set" (any spelling) cannot override D-SET.
  for (const stored of ["D-set", "d-set", " D-Set "]) {
    assert.equal(effectiveSettingValue("company.display_name", stored), "D-SET");
    assert.equal(effectiveSettingValue("company.short_name", stored), "D-SET");
  }
  // Company identity is not the product name and is never rewritten.
  assert.equal(effectiveSettingValue("document.company_name", "E-Set Engineering Services"), "E-Set Engineering Services");
  assert.equal(DEFAULT_BRANDING.companyName, "E-Set Engineering Services");
  assert.equal(DEFAULT_BRANDING.system, "D-SET");
  assert.equal(pushText({ event_type: "unknown.event", payload: {} }).title, "D-SET");
});

test("public content and the dynamic PWA manifest serve D-SET over the migration-seeded values", async () => {
  const seeded = (await pool.query("SELECT key, value FROM cms_settings WHERE key IN ('company.display_name','company.short_name') ORDER BY key")).rows;
  assert.deepEqual(seeded.map((r) => r.value), ["E-Set Digital Management System", "E-Set DMS"], "migrations still seed the former name (unchanged)");
  const content = (await (await fetch(`${server.baseUrl}/api/v1/cms/public-content`)).json()).data;
  assert.equal(content["company.display_name"], "D-SET");
  assert.equal(content["company.short_name"], "D-SET");
  assert.equal(content["login.help"], "Use your E-Set account to continue.", "company wording is unchanged");
  const manifest = await (await fetch(`${server.baseUrl}/api/v1/cms/branding/manifest.webmanifest`)).json();
  assert.equal(manifest.name, "D-SET");
  assert.equal(manifest.short_name, "D-SET");
  // PWA identity, scope and start URL unchanged.
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
});
