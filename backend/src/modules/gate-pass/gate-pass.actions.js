import { getGuardDashboard, listGatePasses } from "./gate-pass.service.js";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: process.env.APP_TIMEZONE || "Asia/Karachi" });
export const providers = [
  { id: "gate_pass.approvals", module: "gate_pass", label: "Gate passes awaiting approval", permissions: ["gate_pass.approve"],
    list: async (actor) => (await listGatePasses(actor, { status: "PENDING_APPROVAL", page: 1, pageSize: 50 })).rows.filter((g) => g.created_by_user_id !== actor.id).map((g) => ({
      id: `gp:${g.id}`, title: `Gate pass ${g.gate_pass_number}`, summary: g.destination ? `To ${g.destination}` : null, status: "Awaiting approval",
      createdAt: g.submitted_at ?? g.created_at, category: "Gate pass approvals", to: `/gate-passes/${g.id}` })) },
  // A real due date: the expected return date recorded on the pass.
  { id: "gate_pass.overdue", module: "gate_pass", label: "Vehicles overdue back", permissions: ["gate_pass.exit", "gate_pass.return", "gate_pass.view_site"],
    list: async (actor) => {
      const t = today();
      const rows = actor.permissions.has("gate_pass.view_site")
        ? (await listGatePasses(actor, { status: "VEHICLE_OUTSIDE", page: 1, pageSize: 100 })).rows
        : (await getGuardDashboard(actor)).vehiclesOutside;
      return rows.filter((g) => g.expected_return_date && g.expected_return_date < t).map((g) => ({
        id: `gp-overdue:${g.id}`, title: `Gate pass ${g.gate_pass_number} · ${g.vehicle_registration ?? "vehicle"}`, summary: g.destination ? `At ${g.destination}` : null,
        status: "Overdue back", dueDate: g.expected_return_date, priority: "HIGH", createdAt: g.departure_at ?? null, category: "Vehicle returns",
        to: actor.permissions.has("gate_pass.view_site") ? `/gate-passes/${g.id}` : `/guard/gate-passes/${g.id}` }));
    } },
];
