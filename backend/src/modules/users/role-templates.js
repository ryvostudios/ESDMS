// Starting points for company-defined roles. Suggestions only: the editor
// sees and changes every permission, and can only keep what they may
// delegate. None of these is official company policy (docs/v2/OPEN_DECISIONS.md).
export const ROLE_TEMPLATES = Object.freeze([
  {
    key: "admin_lead",
    name: "Admin Lead",
    description: "Takes daily attendance for enrolled employees at their assigned site and finalizes it. No payroll, compensation, price or governance access.",
    permissions: ["employees.view", "attendance.view_site", "attendance.mark", "attendance.finalize", "attendance.self.view", "attendance.self.correct"],
  },
  {
    key: "assistant_hr_manager",
    name: "Assistant HR Manager",
    description: "Supports HR with employee records, documents and leave decisions.",
    permissions: ["employees.view", "employees.update", "employee_documents.view", "employee_documents.manage", "leave.approve", "rotation.view"],
  },
  {
    key: "site_engineer",
    name: "Site Engineer",
    description: "Raises department material demands and gate pass requests.",
    permissions: ["material_catalog.view", "demand.view", "demand.create", "demand.edit", "demand.submit", "gate_pass.view_own", "gate_pass.create", "gate_pass.edit_draft", "gate_pass.submit"],
  },
  {
    key: "store_keeper",
    name: "Store Keeper",
    description: "Receives delivered material and confirms receipts.",
    permissions: ["material_catalog.view", "dc.view", "receiving.view", "receiving.receive", "receiving.confirm"],
  },
  {
    key: "procurement_manager",
    name: "Procurement Manager",
    description: "Prices demands, records purchasing and manages delivery challans.",
    permissions: ["demand.view", "procurement.pricing", "procurement.purchase", "procurement.view_prices", "procurement.export", "ipo.view", "dc.view", "dc.manage"],
  },
  {
    key: "hse_officer",
    name: "HSE Officer",
    description: "Placeholder for the planned HSE module (not implemented). Grants read access to employee records only.",
    permissions: ["employees.view"],
  },
  {
    key: "wtg_supervisor",
    name: "WTG Supervisor",
    description: "Raises WTG department demands and gate pass requests.",
    permissions: ["material_catalog.view", "demand.view", "demand.create", "demand.submit", "gate_pass.view_own", "gate_pass.create", "gate_pass.submit"],
  },
]);
