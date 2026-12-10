import { setupExceptions } from "./setup.service.js";

// One item for the whole setup list (count = employees with anything
// missing, as on the setup page); the page itself breaks it down by kind.
export const providers = [
  { id: "workforce_insights.setup", module: "workforce_insights", label: "Workforce setup to complete", permissions: ["workforce_insights.setup"],
    list: async (actor) => {
      const s = await setupExceptions(actor, {});
      const n = s.total - s.complete;
      if (n <= 0) return [];
      const kinds = Object.entries(s.counts).filter(([, c]) => c > 0).map(([k, c]) => `${s.issueTypes[k].label.toLowerCase()} (${c})`);
      return [{ id: "setup", title: `${n} employee(s) with incomplete workforce setup`, summary: kinds.join(", "), status: "Incomplete setup",
        createdAt: null, category: "Workforce setup", count: n, to: "/workforce/setup" }];
    } },
];
