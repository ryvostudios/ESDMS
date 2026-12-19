import { ValidationError } from "../../shared/errors/app-error.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { listOpenDeliveries } from "./receiving.service.js";

// Deliveries still open for receiving, from Receiving's own scoped queue
// (department scope; fallback custodians see their site's open deliveries).
async function outstanding(actor, f, { workbook }) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const r = await listOpenDeliveries(actor, { departmentId: f.departmentId, page, pageSize: 100 });
    rows.push(...r.rows);
    if (rows.length >= r.total || !r.rows.length) break;
    if (rows.length > 20_000) throw new ValidationError("Too many open deliveries to export. Narrow by department.");
  }
  tableReport(workbook, { brand: await branding(), title: "Outstanding receiving operations", context: "Delivery challans finalized and not yet fully received",
    columns: [{ key: "dc_number", header: "Delivery challan", width: 18 }, { key: "ipo_number", header: "IPO", width: 16 }, { key: "demand_number", header: "Demand", width: 16 },
      { key: "department_name", header: "Department", width: 18 }, { key: "site_name", header: "Site", width: 16 }, { key: "status", header: "Status", width: 14 },
      { key: "line_count", header: "Lines", type: "number" }, { key: "finalized_at", header: "Finalized", type: "datetime", width: 17 }], rows });
  return { count: rows.length };
}

export const providers = [
  { id: "receiving.outstanding", module: "receiving", category: "RECEIVING", title: "Outstanding receiving operations", confidentiality: "INTERNAL",
    description: "Finalized delivery challans still waiting to be received, oldest first.", permissions: ["receiving.receive", "receiving.confirm", "receiving.fallback_receive", "procurement.export"],
    requires: ["receiving.view"], scopes: ["department"], filters: { departmentId: {} }, render: outstanding },
];
