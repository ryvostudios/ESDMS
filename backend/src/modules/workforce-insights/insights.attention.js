import { setupExceptions } from "./setup.service.js";

// Attention counters (shared/dashboard/attention.js).
export const counters = [
  { id: "workforce_insights.setup", module: "workforce_insights", label: "Employees with incomplete workforce setup", to: "/workforce/setup",
    permissions: ["workforce_insights.setup"], count: async (actor) => { const s = await setupExceptions(actor, {}); return s.total - s.complete; } },
];
