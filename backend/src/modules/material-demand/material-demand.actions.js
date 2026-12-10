import { listIpos } from "../ipo/ipo.service.js";
import { listPricingQueue } from "../procurement/procurement-pricing.service.js";
import { listDemands } from "./material-demand.service.js";

// Procurement chain actions, from each module's own scoped list service.
const demand = (d, extra) => ({ id: `demand:${d.id}:${extra.status}`, title: `Demand ${d.demand_number}`, summary: d.department_name ?? null,
  createdAt: d.submitted_at ?? d.created_at, department: d.department_name, to: `/demands/${d.id}`, ...extra });
export const providers = [
  { id: "material_demand.initial-review", module: "material_demand", label: "Demands awaiting review or approval", permissions: ["demand.review", "demand.approve"],
    list: async (actor) => (await listDemands(actor, { status: "PENDING_INITIAL_REVIEW", page: 1, pageSize: 50 })).rows
      .filter((d) => d.created_by_user_id !== actor.id).map((d) => demand(d, { status: "Awaiting review", category: "Demand approvals" })) },
  { id: "material_demand.final-approval", module: "material_demand", label: "Demands awaiting final approval", permissions: ["demand.review", "demand.approve"],
    list: async (actor) => (await listDemands(actor, { status: "PENDING_FINAL_APPROVAL", page: 1, pageSize: 50 })).rows
      .map((d) => demand(d, { status: "Awaiting final approval", category: "Final procurement approvals" })) },
  { id: "procurement.pricing", module: "procurement", label: "Demands to price", permissions: ["procurement.pricing"],
    list: async (actor) => (await listPricingQueue(actor, { page: 1, pageSize: 50 })).rows.map((d) => ({ ...demand(d, { status: d.status === "PRICING_REVISION_REQUIRED" ? "Revision required" : "Ready for pricing", category: "Procurement pricing" }), to: `/procurement/pricing/${d.id}` })) },
  { id: "ipo.purchasing", module: "ipo", label: "IPOs to purchase", permissions: ["procurement.purchase"],
    list: async (actor) => {
      const out = [];
      for (const status of ["GENERATED", "ACKNOWLEDGED", "PURCHASING"]) {
        out.push(...(await listIpos(actor, { status, page: 1, pageSize: 50 })).rows.map((i) => ({ id: `ipo:${i.id}`, title: `IPO ${i.ipo_number}`, summary: i.department_name ?? null,
          status: { GENERATED: "New", ACKNOWLEDGED: "Acknowledged", PURCHASING: "Purchasing" }[status], createdAt: i.created_at, category: "Purchasing", to: `/ipos/${i.id}` })));
      }
      return out;
    } },
];
