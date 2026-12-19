import pool from "../../config/database.js";
import { hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";
import { MODULES } from "../../shared/modules/module-registry.js";
import { assertRowLimit, MAX_ROWS } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { audit as auditQuery } from "./cms.repository.js";
import { integrations } from "./cms.service.js";

// System administration and audit reports (cms.audit.export). Audit rows
// come from the Audit Center's own query: raw metadata is never selected,
// site scope applies, and events without a captured site stay CEO-only.
// Integration summaries carry states only: never credentials, tokens,
// account identifiers or environment values.
const STATE_FILL = { ENABLED: null, READ_ONLY: FILLS.INFO, MAINTENANCE: FILLS.WARN, DISABLED: FILLS.MUTED };
const S = (id, category, title, description, requires, filters, render) => ({ id: `system_administration.${id}`, module: "system_administration", category, title, description,
  confidentiality: "CONFIDENTIAL", permissions: ["cms.audit.export"], requires, scopes: ["company"], filters, render });

async function auditRows(actor, f, action = null) {
  const ceo = hasCompanyWideAdministration(actor);
  const result = await auditQuery({ scope: actor.siteId, ceo, query: { siteId: ceo ? f.siteId ?? null : null, action, actorId: null,
    from: f.from ? `${f.from}T00:00:00Z` : null, to: f.to ? `${f.to}T23:59:59.999Z` : null, page: 1, pageSize: MAX_ROWS } });
  if (result.hasMore) assertRowLimit({ length: MAX_ROWS + 1 });
  return result.items;
}

async function modules(actor, f, { workbook }) {
  const { rows: states } = await pool.query("SELECT ms.module_id, ms.state, ms.reason, ms.changed_at, s.name AS site FROM module_states ms LEFT JOIN sites s ON s.id = ms.site_id");
  const rows = MODULES.map((m) => {
    const company = states.find((x) => x.module_id === m.id && !x.site);
    const sites = states.filter((x) => x.module_id === m.id && x.site).map((x) => `${x.site}: ${x.state}`).join("; ");
    return { name: m.name, id: m.id, category: m.category, status: m.status === "implemented" ? "Implemented" : "Planned", core: m.core ? "Always on" : "",
      depends: m.dependsOn.join(", "), state: m.status === "implemented" ? company?.state ?? "ENABLED" : "", sites, reason: company?.reason ?? "", changed: company?.changed_at ?? null };
  });
  tableReport(workbook, { brand: await branding(), title: "Module configuration", context: "Lifecycle state company-wide and per site", freezeColumns: 1,
    columns: [{ key: "name", header: "Module", width: 26 }, { key: "id", header: "Identifier", width: 20 }, { key: "category", header: "Category", width: 14 }, { key: "status", header: "Status", width: 13 },
      { key: "core", header: "Protected", width: 11 }, { key: "state", header: "Company-wide state", width: 18, fill: (r) => STATE_FILL[r.state] }, { key: "sites", header: "Site overrides", width: 36 },
      { key: "depends", header: "Depends on", width: 24 }, { key: "reason", header: "Reason", width: 30 }, { key: "changed", header: "Changed", type: "datetime", width: 17 }], rows });
  return { count: rows.length };
}

const AUDIT_COLUMNS = [{ key: "created_at", header: "When", type: "datetime", width: 17 }, { key: "action", header: "Event", width: 30 }, { key: "actor_name", header: "By", width: 22 },
  { key: "target", header: "About", width: 30 }, { key: "detail", header: "Detail", width: 34 }];
const auditView = (r) => ({ ...r, action: r.action.toLowerCase().replaceAll("_", " "),
  target: r.target_user_name ? `${r.target_user_name} (${r.target_user_email})` : r.target_employee_name ? `${r.target_employee_name} · ${r.target_employee_code}` : "",
  detail: [r.capability_code, r.configuration_key].filter(Boolean).join(" · ") });

async function auditHistory(actor, f, { workbook }) {
  const rows = (await auditRows(actor, f)).map(auditView);
  tableReport(workbook, { brand: await branding(), title: "Governance audit history", context: `${f.from} to ${f.to} · event metadata withheld`, columns: AUDIT_COLUMNS, rows, freezeColumns: 1 });
  return { count: rows.length };
}

async function moduleHistory(actor, f, { workbook }) {
  const rows = (await auditRows(actor, f, "MODULE_STATE_CHANGED")).map(auditView);
  tableReport(workbook, { brand: await branding(), title: "Module lifecycle history", context: `${f.from} to ${f.to}`, columns: AUDIT_COLUMNS, rows, freezeColumns: 1 });
  return { count: rows.length };
}

async function integrationSummary(actor, f, { workbook }) {
  const { rows: storage } = await pool.query("SELECT provider, status, last_success_at, last_test_at, last_error FROM cloud_storage_connections ORDER BY provider");
  const rows = [
    ...integrations().map((i) => ({ name: i.name, state: i.state.replaceAll("_", " "), detail: i.detail })),
    ...storage.map((c) => ({ name: `Cloud storage: ${c.provider}`, state: c.status, detail: c.last_error ? `Last problem: ${c.last_error}` : "", last_success: c.last_success_at, last_test: c.last_test_at })),
  ];
  tableReport(workbook, { brand: await branding(), title: "Integration configuration summary", context: "States only; no credentials, tokens or account identifiers",
    columns: [{ key: "name", header: "Integration", width: 30 }, { key: "state", header: "State", width: 16 }, { key: "detail", header: "Detail", width: 60 },
      { key: "last_success", header: "Last success", type: "datetime", width: 17 }, { key: "last_test", header: "Last test", type: "datetime", width: 17 }], rows, freezeColumns: 1 });
  return { count: rows.length };
}

const period = { default: "CURRENT_MONTH", maxDays: 366 };
export const providers = [
  S("modules", "ADMINISTRATION", "Module configuration", "Every module with its lifecycle state company-wide and per site, dependencies and last change.", ["modules.view"], {}, modules),
  S("module-history", "SECURITY_AUDIT", "Module lifecycle history", "When modules were switched on, off, read-only or into maintenance, and by whom.", ["cms.audit.view", "modules.view"], { siteId: {}, period }, moduleHistory),
  S("audit", "SECURITY_AUDIT", "Governance audit history", "Administrative and governance events: what happened, by whom and about whom (details withheld).", ["cms.audit.view"], { siteId: {}, period }, auditHistory),
  S("integrations", "ADMINISTRATION", "Integration configuration summary", "Whether each integration is configured and when it last worked. No credentials.", ["cms.integrations.view"], {}, integrationSummary),
];
