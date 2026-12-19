import { balances } from "./rotation-entitlements.service.js";

export const providers = [
  { id: "rotation.reconciliation", module: "rotation", label: "Rotation balances needing reconciliation", permissions: ["rotation.adjust"],
    list: async (actor) => (await balances(actor, { setup: "RECONCILIATION" })).map((r) => ({
      id: `rot-reconcile:${r.employeeId}`, title: r.name, summary: r.reconciliationFlags > 0 ? `${r.reconciliationFlags} entitlement(s) affected by an attendance correction` : "Legacy balance to reconcile",
      status: "Needs reconciliation", createdAt: null, site: r.siteName, category: "Rotation reconciliation", to: "/workforce/rotation" })) },
];
