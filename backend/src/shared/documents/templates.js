import { z } from "zod";

export const DOCUMENT_TEMPLATES = Object.freeze({
  gate_pass: { title: "Gate Pass", signatures: [] },
  gate_pass_completion: { title: "Gate Pass Completion Record", signatures: [] },
  ipo: { title: "Internal Purchase Order", signatures: ["E-Set Management Representative", "Procurement Team Representative"] },
  delivery_challan: { title: "Delivery Challan", signatures: ["E-Set Representative", "Receiving / O&M Representative"] },
  demand_list: { title: "Material Demand List", signatures: [] },
});

const text = (max) => z.string().trim().max(max).regex(/^[^<>\u0000-\u001f\u007f]*$/);
const template = z.strictObject({
  title: text(70),
  headerText: text(120),
  footerText: text(180),
  contactLine: text(110),
  layout: z.enum(["STANDARD", "COMPACT_HEADER"]),
  showLogo: z.boolean(),
  signatureLabels: z.array(text(55)).max(2),
});

export const documentType = z.enum(Object.keys(DOCUMENT_TEMPLATES));
export const EMPTY_TEMPLATE = { title: "", headerText: "", footerText: "", contactLine: "", layout: "STANDARD", showLogo: true, signatureLabels: [] };

export const documentTemplate = (type) => template.refine(
  (value) => value.signatureLabels.length <= DOCUMENT_TEMPLATES[type].signatures.length,
  "This document does not have those signature labels.",
);

export function decodeDocumentTemplates(value) {
  try {
    const stored = JSON.parse(value);
    return Object.fromEntries(Object.entries(DOCUMENT_TEMPLATES).flatMap(([key]) => {
      const result = documentTemplate(key).safeParse(stored?.[key]);
      return result.success ? [[key, result.data]] : [];
    }));
  } catch {
    return {};
  }
}

export function signatureLabels(brand, roles) {
  return roles.map((role, index) => {
    const detail = brand.template?.signatureLabels?.[index];
    return detail ? `${role}\n${detail}` : role;
  });
}
