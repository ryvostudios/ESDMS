import { z } from "zod";
import { logServerError } from "../logging/safe-logger.js";
import { effectiveStates } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";
import { ValidationError } from "../errors/app-error.js";
import { PROVIDERS } from "./registry.js";

// Action Center aggregation. Runs only the providers the user may run
// (effective permissions with DENY, employee link) for modules available at
// their site; READ_ONLY modules contribute nothing (no action can be taken).
// A failing provider is reported as such — never as zero.

const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE", "READ_ONLY"]);
const PER_PROVIDER = 200;

async function runProviders(actor, { module, provider } = {}) {
  const states = effectiveStates(await restrictedStateRows(), actor.siteId);
  const mine = PROVIDERS.filter((p) => (!module || p.module === module) && (!provider || p.id === provider)
    && (!p.permissions?.length || p.permissions.some((c) => actor.permissions.has(c))) && (!p.requiresEmployee || actor.employeeId));
  const available = mine.filter((p) => !UNAVAILABLE.has(states[p.module]));
  const unavailable = mine.filter((p) => UNAVAILABLE.has(states[p.module])).map((p) => ({ id: p.id, module: p.module, label: p.label, state: states[p.module] }));
  const settled = await Promise.allSettled(available.map((p) => p.list(actor, { limit: PER_PROVIDER })));
  const groups = available.map((p, i) => {
    if (settled[i].status === "rejected") {
      logServerError(settled[i].reason, undefined, { operation: `actions.${p.id}` });
      return { id: p.id, module: p.module, label: p.label, error: true, items: [] };
    }
    const items = settled[i].value.slice(0, PER_PROVIDER).map((x) => ({ ...x, provider: p.id, module: p.module }));
    return { id: p.id, module: p.module, label: p.label, error: false, items };
  });
  return { groups, unavailable };
}

// Count of work behind an item: setup summaries represent several employees.
const weight = (x) => x.count ?? 1;

export async function summary(actor) {
  const { groups, unavailable } = await runProviders(actor);
  return {
    total: groups.reduce((s, g) => s + g.items.reduce((t, x) => t + weight(x), 0), 0),
    providers: groups.map((g) => ({ id: g.id, module: g.module, label: g.label, error: g.error, count: g.error ? null : g.items.reduce((t, x) => t + weight(x), 0),
      to: g.items[0]?.to ?? null })),
    unavailable,
  };
}

const listSchema = z.object({
  module: z.string().max(40).optional(),
  provider: z.string().max(60).optional(),
  category: z.string().max(60).optional(),
  mine: z.enum(["true", "false"]).optional(),
  priority: z.enum(["HIGH"]).optional(),
  search: z.string().trim().max(80).optional(),
  site: z.string().max(150).optional(),
  department: z.string().max(150).optional(),
  sort: z.enum(["oldest", "newest", "due"]).default("oldest"),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

export async function list(actor, query) {
  const r = listSchema.safeParse(query ?? {});
  if (!r.success) throw new ValidationError("Invalid filters.", z.flattenError(r.error));
  const f = r.data;
  const { groups, unavailable } = await runProviders(actor, { module: f.module, provider: f.provider });
  const term = f.search?.toLowerCase();
  let items = groups.flatMap((g) => g.items).filter((x) => (!f.category || x.category === f.category) && (f.mine !== "true" || x.assignedToMe)
    && (!f.priority || x.priority === f.priority) && (!f.site || x.site === f.site) && (!f.department || x.department === f.department)
    && (!term || `${x.title} ${x.summary ?? ""} ${x.status ?? ""}`.toLowerCase().includes(term)));
  const time = (x) => (x.createdAt ? new Date(x.createdAt).getTime() : Number.MAX_SAFE_INTEGER);
  items.sort(f.sort === "newest" ? (a, b) => time(b) - time(a)
    : f.sort === "due" ? (a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || time(a) - time(b)
      : (a, b) => time(a) - time(b));
  const total = items.length;
  items = items.slice((f.page - 1) * f.pageSize, f.page * f.pageSize);
  const all = groups.flatMap((g) => g.items);
  return {
    items, total, page: f.page, pageSize: f.pageSize,
    facets: {
      modules: [...new Set(groups.map((g) => g.module))],
      categories: [...new Set(all.map((x) => x.category))].filter(Boolean),
      sites: [...new Set(all.map((x) => x.site))].filter(Boolean),
      departments: [...new Set(all.map((x) => x.department))].filter(Boolean),
    },
    providerErrors: groups.filter((g) => g.error).map((g) => ({ id: g.id, label: g.label })),
    unavailable,
  };
}
