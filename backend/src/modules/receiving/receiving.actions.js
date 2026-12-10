import { listOpenDeliveries, listReceipts } from "./receiving.service.js";

export const providers = [
  { id: "receiving.deliveries", module: "receiving", label: "Deliveries to receive", permissions: ["receiving.receive"],
    list: async (actor) => (await listOpenDeliveries(actor, { page: 1, pageSize: 50 })).rows.map((dc) => ({ id: `dc:${dc.id}`, title: `Delivery challan ${dc.dc_number}`,
      summary: dc.department_name ?? null, status: dc.status === "RECEIVING" ? "Partly received" : "Ready to receive", createdAt: dc.finalized_at ?? dc.created_at,
      category: "Receiving", to: `/receiving/challans/${dc.id}` })) },
  { id: "receiving.confirmations", module: "receiving", label: "Receipts to confirm", permissions: ["receiving.confirm"],
    list: async (actor) => (await listReceipts(actor, { status: "PENDING_CONFIRMATION", page: 1, pageSize: 50 })).rows.map((r) => ({ id: `receipt:${r.id}`,
      title: `Receipt ${r.receipt_number ?? r.dc_number ?? ""}`.trim(), summary: r.department_name ?? null, status: "Awaiting department confirmation",
      createdAt: r.created_at, category: "Receiving confirmations", to: `/receiving/receipts/${r.id}` })) },
];
