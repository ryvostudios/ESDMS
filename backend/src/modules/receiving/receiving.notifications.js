// Delivery Challan and receiving events. Document numbers only.
const ref = (p) => (p.dcNumber ? `Delivery challan ${p.dcNumber}` : p.receiptNumber ? `Receipt ${p.receiptNumber}` : null);
// Full detail only while the reader still has receiving access.
const ACCESS = ["receiving.view", "receiving.receive", "receiving.confirm", "receiving.fallback_receive"];
export const events = [
  { type: "DELIVERY_CHALLAN_FINALIZED", module: "delivery_challan", category: "RECEIVING", title: "A delivery is ready to receive", describe: ref, link: (r) => `/receiving/challans/${r.entity_id}`, access: ACCESS },
  { type: "MATERIAL_RECEIVED", module: "receiving", category: "RECEIVING", title: "Material received for your department", describe: ref, link: (r) => `/receiving/receipts/${r.entity_id}`, access: ACCESS },
  { type: "MATERIAL_RECEIVED_BY_ADMIN", module: "receiving", category: "RECEIVING", title: "Material received on your department's behalf", describe: ref, link: (r) => `/receiving/receipts/${r.entity_id}`, access: ACCESS },
  { type: "MATERIAL_HANDOVER_COMPLETED", module: "receiving", category: "RECEIVING", title: "Material handed over — please confirm", describe: ref, link: (r) => `/receiving/receipts/${r.entity_id}`, access: ACCESS },
  { type: "RECEIVING_DISCREPANCY", module: "receiving", category: "RECEIVING", title: "A delivery discrepancy was recorded", describe: ref, link: (r) => `/receiving/receipts/${r.entity_id}`, priority: "HIGH", access: ACCESS },
];
