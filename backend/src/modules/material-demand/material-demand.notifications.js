// Procurement-chain events (Material Demand, Pricing, IPO). Document
// numbers only; never prices, suppliers or quantities.
const ref = (p) => (p.demandNumber ? `Demand ${p.demandNumber}` : p.ipoNumber ? `IPO ${p.ipoNumber}` : null);
// Full detail only while the reader still has procurement access.
const ACCESS = ["demand.view", "demand.review", "demand.approve", "procurement.pricing", "procurement.purchase", "ipo.view"];
export const events = [
  { type: "DEMAND_SUBMITTED", module: "material_demand", category: "PROCUREMENT", title: "A material demand needs review", describe: ref, link: (r) => `/demands/${r.entity_id}`, access: ACCESS },
  { type: "DEMAND_READY_FOR_PRICING", module: "material_demand", category: "PROCUREMENT", title: "A demand is ready for pricing", describe: ref, link: (r) => `/procurement/pricing/${r.entity_id}`, access: ACCESS },
  { type: "DEMAND_PRICING_SUBMITTED", module: "procurement", category: "PROCUREMENT", title: "Pricing submitted for final approval", describe: ref, link: (r) => `/demands/${r.entity_id}`, access: ACCESS },
  { type: "DEMAND_PRICING_REVISION_REQUIRED", module: "material_demand", category: "PROCUREMENT", title: "Pricing needs revision", describe: ref, link: (r) => `/procurement/pricing/${r.entity_id}`, access: ACCESS },
  { type: "DEMAND_INITIAL_DECIDED", module: "material_demand", category: "PROCUREMENT", title: "Your demand was reviewed", describe: ref, link: (r) => `/demands/${r.entity_id}`, access: ACCESS },
  { type: "DEMAND_WORKFLOW_COMPLETED", module: "ipo", category: "PROCUREMENT", title: "A demand's procurement is complete", describe: ref, link: (r) => `/demands/${r.entity_id}`, access: ACCESS },
  { type: "IPO_GENERATED", module: "ipo", category: "PROCUREMENT", title: "An IPO is ready for purchasing", describe: ref, link: (r) => `/ipos/${r.entity_id}`, access: ACCESS },
  { type: "IPO_CANCELLED", module: "ipo", category: "PROCUREMENT", title: "An IPO was cancelled", describe: ref, link: (r) => (r.entity_type === "IPO" ? `/ipos/${r.entity_id}` : `/demands/${r.entity_id}`), access: ACCESS },
];
