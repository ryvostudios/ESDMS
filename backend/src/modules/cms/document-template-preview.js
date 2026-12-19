import { loadDocumentBranding } from "../../shared/documents/branding.js";
import { documentTemplate, documentType } from "../../shared/documents/templates.js";
import { generateDeliveryChallanPdf } from "../delivery-challan/delivery-challan.pdf.js";
import { generateGatePassCompletionPdf } from "../gate-pass/gate-pass.completion-pdf.js";
import { generateGatePassPdf } from "../gate-pass/gate-pass.pdf.js";
import { generateIpoPdf } from "../ipo/ipo.pdf.js";
import { generateDemandListPdf } from "../material-demand/material-demand.pdf.js";
import { parse } from "./cms.service.js";

const DATE = "2026-10-14T09:30:00+05:00";
const ITEMS = Array.from({ length: 18 }, (_, index) => {
  const name = `Sample material ${index + 1} · mount and weatherproof connection components`;
  return {
    item_name_snapshot: name, description: name, part_number: `ITEM-${index + 1}`,
    line_no: index + 1, unit: "EA", uom_code_snapshot: "EA", uom_name_snapshot: "Each",
    quantity: "2.00", requested_quantity: "2.00", approved_quantity: "2.00",
    estimated_unit_price: "100.00", estimated_line_total: "200.00",
  };
});
const DETAILS = {
  department_name: "Sample Operations", site_name: "Synthetic Site", created_by_name: "Sample Author",
  created_at: DATE, submitted_at: DATE, demand_number: "PREVIEW-DM-001", demand_revision: 1,
};
const GATE_PASS = {
  gate_pass_number: "PREVIEW-GP-001", status: "COMPLETED", site_name: DETAILS.site_name,
  issuing_department_name: DETAILS.department_name, created_at: DATE, departure_at: DATE, return_at: DATE,
  requested_by: "Sample Requester", destination: "Sample maintenance yard", driver_name: "Sample Driver",
  driver_phone: "0000000000", vehicle_registration: "PREVIEW-01", purpose: "WORKSHOP_VISIT",
  approved_by_name: "Sample Approver", approved_at: DATE, created_by_name: DETAILS.created_by_name,
};
const render = {
  gate_pass: (brand) => generateGatePassPdf(GATE_PASS, ITEMS, "https://example.invalid/guard/verify/synthetic-preview", brand),
  gate_pass_completion: (brand) => generateGatePassCompletionPdf(GATE_PASS, ITEMS, [], brand),
  ipo: (brand) => generateIpoPdf({
    ipo: { ...DETAILS, ipo_number: "PREVIEW-IPO-001", generated_at: DATE, status: "GENERATED", currency: "PKR", estimated_total: "3600.00" },
    lines: ITEMS, approvals: [{ approval_type: "FORMAL_APPROVAL", actor_name: "Sample Approver", created_at: DATE }],
  }, brand),
  delivery_challan: (brand) => generateDeliveryChallanPdf({
    deliveryChallan: { ...DETAILS, dc_number: "PREVIEW-DC-001", ipo_number: "PREVIEW-IPO-001", finalized_at: DATE, status: "FINALIZED" },
    lines: ITEMS,
  }, brand),
  demand_list: (brand) => generateDemandListPdf({
    demand: { ...DETAILS, revision: 1, status: "SUBMITTED" }, lines: ITEMS, approvals: [],
  }, brand),
};

export async function previewDocumentTemplate(type, body) {
  const key = parse(documentType, type);
  const template = parse(documentTemplate(key).nullable(), body ?? null);
  const brand = await loadDocumentBranding();
  return render[key]({ ...brand, template: { ...template, headerText: ["Synthetic preview", template?.headerText].filter(Boolean).join(" · ") } });
}
