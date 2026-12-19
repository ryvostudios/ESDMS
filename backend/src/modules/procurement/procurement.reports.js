import { renderProcurementExport } from "../reports/procurement-reports.service.js";
import { pricingHistoryProviders } from "./pricing-history.reports.js";

// Procurement chain report providers over the existing scoped datasets.
// Price columns are decided by the dataset SQL itself: without a price
// capability they are never selected (no hidden columns, totals or sheets).
const PRICES = ["procurement.view_prices", "procurement.purchase", "procurement.pricing"];
const filters = { siteId: {}, departmentId: {}, search: {}, period: { default: "CURRENT_YEAR", allowAll: true, maxDays: 3660 } };
const run = (key) => (actor, f, { workbook }) => renderProcurementExport(actor, key, { siteId: f.siteId, departmentId: f.departmentId, from: f.from, to: f.to, reference: f.search }, workbook);
const P = (key, module, category, title, description, confidentiality, extra = {}) => ({ id: `${module}.${key}`, module, category, title, description, confidentiality,
  permissions: ["procurement.export"], scopes: ["site", "department"], filters, render: run(extra.dataset ?? key), ...extra });

export const providers = [
  ...pricingHistoryProviders,
  P("demand-history", "procurement", "PROCUREMENT", "Material demand register", "Demands and their lines with line decisions, exclusion reasons and approval dates (estimated prices only with price access).", "RESTRICTED", { dataset: "demand-history" }),
  P("ipo-history", "procurement", "PROCUREMENT", "IPO register and line items", "Internal purchase orders with status dates and their lines (estimates only with price access).", "RESTRICTED", { dataset: "ipo-history" }),
  P("purchasing-history", "procurement", "PROCUREMENT", "Purchasing history and pending purchasing", "Approved, purchased and outstanding quantities per IPO line with estimated and actual prices.", "RESTRICTED",
    { dataset: "procurement-history", permissions: PRICES, requires: ["procurement.export"] }),
  P("traceability", "procurement", "PROCUREMENT", "Completed procurement history", "Each demand line from request through IPO, purchase, delivery and receipt (prices only with price access).", "RESTRICTED", { dataset: "traceability" }),
  P("delivery-challans", "procurement", "RECEIVING", "Delivery Challan register", "Delivery challans with their lines and status dates.", "CONFIDENTIAL", { dataset: "delivery-challan-history" }),
  P("receiving", "procurement", "RECEIVING", "Material receiving register", "Receipts with partial and discrepancy quantities, handover, fallback custody and department confirmation. Not stock on hand.", "CONFIDENTIAL", { dataset: "receiving-history" }),
];
