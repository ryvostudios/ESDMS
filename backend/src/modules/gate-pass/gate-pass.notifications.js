// Gate Pass events. In-app text names the pass number only; WhatsApp and
// SYSTEM jobs (PDFs) keep their own delivery rules.
const ref = (p) => (p.gatePassNumber ? `Gate pass ${p.gatePassNumber}` : null);
const detail = (row) => (row.recipient_role === "GATE_GUARD" ? `/guard/gate-passes/${row.entity_id}` : `/gate-passes/${row.entity_id}`);
// Full detail only while the reader can still open gate passes.
const ACCESS = ["gate_pass.view_own", "gate_pass.view_site", "gate_pass.verify", "gate_pass.exit", "gate_pass.return"];
export const events = [
  { type: "GATE_PASS_SUBMITTED", module: "gate_pass", category: "GATE_PASS", title: "A gate pass needs approval", describe: ref, link: detail, access: ACCESS },
  { type: "GATE_PASS_APPROVED", module: "gate_pass", category: "GATE_PASS", title: "Gate pass approved", describe: ref, link: detail, channels: ["IN_APP", "PUSH", "WHATSAPP"], access: ACCESS },
  { type: "GATE_PASS_REJECTED", module: "gate_pass", category: "GATE_PASS", title: "Your gate pass wasn't approved", describe: ref, link: detail, access: ACCESS },
  { type: "GATE_PASS_RETURN_OVERDUE", module: "gate_pass", category: "GATE_PASS", title: "A vehicle is overdue back", describe: (p) => [ref(p), p.expectedReturnDate && `expected ${p.expectedReturnDate}`].filter(Boolean).join(", ") || null, link: detail, priority: "HIGH", access: ACCESS },
  { type: "GATE_PASS_COMPLETED", module: "gate_pass", category: "GATE_PASS", title: "Gate pass completed", describe: ref, link: detail, channels: ["WHATSAPP"], access: ACCESS },
];
