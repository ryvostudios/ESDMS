import { overview } from "./it-authority.service.js";

export const providers = [
  { id: "users.it-authority", module: "access_governance", label: "IT Manager authority requests", permissions: ["it_authority.approve"],
    list: async (actor) => (await overview(actor)).requests.filter((q) => q.status === "PENDING").map((q) => ({ id: `it-auth:${q.id}`,
      title: "IT Manager authority request", summary: null, status: "Awaiting your decision", createdAt: q.created_at, category: "Administration requests",
      assignedToMe: true, to: "/cms/it-authority" })) },
];
