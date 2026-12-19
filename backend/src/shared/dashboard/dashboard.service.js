import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { withTransaction } from "../db/with-transaction.js";
import { ConflictError, ValidationError } from "../errors/app-error.js";
import { MODULES, effectiveStates } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";

// Dashboard widget registry (docs/v2/DASHBOARDS.md §Registry). Widgets are
// declared in each module's manifest (`dashboard: [...]`). The server decides
// which ones a user gets — effective permissions (DENY applied), whether
// they're an employee, and module state at their site — then applies the
// app-wide settings and the user's own layout. Preferences can only hide or
// reorder what's already allowed; they never grant anything.

const HIDDEN_STATES = new Set(["DISABLED", "MAINTENANCE", "NOT_IMPLEMENTED"]);
const PERIODS = ["TODAY", "7D", "30D", "90D"];

export function allWidgets() {
  return MODULES.flatMap((m) => (m.dashboard ?? []).map((w, index) => ({ ...w, module: m.id, core: m.core, index })));
}

const allowed = (actor, list) => !list?.length || list.some((p) => actor.permissions.has(p));

async function prefsOf(userId, executor = pool) {
  const { rows } = await executor.query("SELECT * FROM dashboard_preferences WHERE user_id = $1", [userId]);
  return rows[0] ?? { hidden_widgets: [], widget_order: [], default_period: null, saved_filters: {}, revision: 0 };
}
async function settingsRow(executor = pool) {
  return (await executor.query("SELECT * FROM dashboard_settings")).rows[0];
}

export async function availableWidgets(actor) {
  const states = effectiveStates(await restrictedStateRows(), actor.siteId);
  return allWidgets().filter((w) => {
    const state = w.core ? "ENABLED" : states[w.module];
    return !HIDDEN_STATES.has(state) && allowed(actor, w.permissions) && (!w.requiresEmployee || actor.employeeId);
  }).map((w) => ({ ...w, moduleState: w.core ? "ENABLED" : states[w.module] }));
}

export async function dashboardFor(actor) {
  const [widgets, prefs, settings] = await Promise.all([availableWidgets(actor), prefsOf(actor.id), settingsRow()]);
  const order = new Map(prefs.widget_order.map((id, i) => [id, i]));
  const visible = widgets
    .filter((w) => !w.optional || !settings.disabled_widgets.includes(w.id))
    .sort((a, b) => Number(Boolean(a.optional)) - Number(Boolean(b.optional))
      || (order.get(a.id) ?? 1000 + (a.priority ?? 50)) - (order.get(b.id) ?? 1000 + (b.priority ?? 50)) || a.index - b.index);
  const quickActions = [];
  const seen = new Set();
  for (const w of visible) {
    for (const qa of w.quickActions ?? []) {
      if (seen.has(qa.to) || !allowed(actor, qa.permissions)) continue;
      seen.add(qa.to);
      quickActions.push({ label: qa.label, to: qa.to, primary: Boolean(qa.primary) });
    }
  }
  return {
    widgets: visible.map((w) => ({ id: w.id, title: w.title, module: w.module, moduleState: w.moduleState, optional: Boolean(w.optional),
      hidden: Boolean(w.optional) && prefs.hidden_widgets.includes(w.id), drillDown: w.drillDown ?? null, scopes: w.scopes ?? ["self"],
      links: (w.quickActions ?? []).filter((qa) => allowed(actor, qa.permissions)).map((qa) => ({ label: qa.label, to: qa.to })) })),
    quickActions: quickActions.sort((a, b) => Number(b.primary) - Number(a.primary)),
    preferences: { hiddenWidgets: prefs.hidden_widgets, widgetOrder: prefs.widget_order, defaultPeriod: prefs.default_period ?? settings.default_period,
      savedFilters: prefs.saved_filters, revision: prefs.revision },
  };
}

const prefsSchema = z.object({
  hiddenWidgets: z.array(z.string().max(80)).max(50),
  widgetOrder: z.array(z.string().max(80)).max(50),
  defaultPeriod: z.enum(PERIODS).nullable(),
  savedFilters: z.record(z.string().max(40), z.union([z.string().max(100), z.null()])).refine((v) => Object.keys(v).length <= 20, "Too many saved filters."),
  revision: z.number().int().min(0),
}).strict();

export async function savePreferences(actor, body) {
  const r = prefsSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid dashboard preferences.", z.flattenError(r.error));
  const input = r.data;
  const known = new Map(allWidgets().map((w) => [w.id, w]));
  // Only optional widgets can be hidden; unknown ids are refused.
  if (input.hiddenWidgets.some((id) => !known.get(id)?.optional) || input.widgetOrder.some((id) => !known.has(id))) {
    throw new ValidationError("Only optional widgets can be hidden, and only known widgets ordered.");
  }
  const { rowCount } = await pool.query(
    `INSERT INTO dashboard_preferences (user_id, hidden_widgets, widget_order, default_period, saved_filters)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (user_id) DO UPDATE SET hidden_widgets = EXCLUDED.hidden_widgets, widget_order = EXCLUDED.widget_order,
       default_period = EXCLUDED.default_period, saved_filters = EXCLUDED.saved_filters, revision = dashboard_preferences.revision + 1, updated_at = CURRENT_TIMESTAMP
     WHERE dashboard_preferences.revision = $6`,
    [actor.id, [...new Set(input.hiddenWidgets)], [...new Set(input.widgetOrder)], input.defaultPeriod, JSON.stringify(input.savedFilters), input.revision]);
  if (!rowCount) throw new ConflictError("Your dashboard was changed in another window. Reload and try again.");
  return dashboardFor(actor);
}

export async function getSettings() {
  const s = await settingsRow();
  return {
    defaultPeriod: s.default_period, disabledWidgets: s.disabled_widgets, revision: s.revision,
    optionalWidgets: allWidgets().filter((w) => w.optional).map((w) => ({ id: w.id, title: w.title, module: w.module })),
  };
}

const settingsSchema = z.object({ defaultPeriod: z.enum(PERIODS), disabledWidgets: z.array(z.string().max(80)).max(50), revision: z.number().int().min(1) }).strict();

export async function saveSettings(actor, body) {
  const r = settingsSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid dashboard settings.", z.flattenError(r.error));
  const input = r.data;
  const optional = new Set(allWidgets().filter((w) => w.optional).map((w) => w.id));
  if (input.disabledWidgets.some((id) => !optional.has(id))) throw new ValidationError("Only optional widgets can be turned off for everyone; security and attention notices always stay.");
  return withTransaction(async (client) => {
    const before = await settingsRow(client);
    const { rowCount } = await client.query(
      "UPDATE dashboard_settings SET default_period = $1, disabled_widgets = $2, revision = revision + 1, updated_by_user_id = $3, updated_at = CURRENT_TIMESTAMP WHERE revision = $4",
      [input.defaultPeriod, [...new Set(input.disabledWidgets)], actor.id, input.revision]);
    if (!rowCount) throw new ConflictError("Someone else changed these settings. Reload and try again.");
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "DASHBOARD_SETTINGS_CHANGED",
      metadata: { before: { defaultPeriod: before.default_period, disabledWidgets: before.disabled_widgets }, after: { defaultPeriod: input.defaultPeriod, disabledWidgets: input.disabledWidgets } } });
    return getSettings();
  });
}
