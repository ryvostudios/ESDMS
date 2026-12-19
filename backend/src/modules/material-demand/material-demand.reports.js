import pool from "../../config/database.js";
import config from "../../config/env.js";
import { ForbiddenError, NotFoundError } from "../../shared/errors/app-error.js";
import { resolveSupplyChainScope } from "../../shared/authorization/supply-chain-scope.js";
import { assertRowLimit, MAX_ROWS } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { scopedSupplyChainFilters, supplyChainFilters } from "../../shared/reports/supply-chain-filters.js";
import { findAllocationReportRows } from "./carry-forward.repository.js";

// Who decided each review and approval slot, when and with what outcome.
// Supply-chain scope as in every procurement export; no prices.
const TYPE = { MANAGEMENT_REVIEW: "Management review", FORMAL_APPROVAL: "Formal approval" };

async function approvals(actor, f, { workbook }) {
  const scope = resolveSupplyChainScope(actor);
  if (scope.tier === "OWN" && !scope.departmentId) throw new NotFoundError("Record not found.");
  if (f.siteId && scope.tier !== "ALL" && f.siteId !== scope.siteId) throw new NotFoundError("Record not found.");
  if (f.departmentId && scope.tier === "OWN" && f.departmentId !== scope.departmentId) throw new NotFoundError("Record not found.");
  const siteId = scope.tier === "ALL" ? f.siteId ?? null : scope.siteId;
  const departmentId = f.departmentId ?? (scope.tier === "OWN" ? scope.departmentId : null);
  const { rows } = await pool.query(
    `SELECT md.demand_number, a.revision, s.name AS site, d.name AS department, a.approval_type, a.approval_stage, a.decision, u.full_name AS decided_by, a.created_at, a.reason
       FROM material_demand_approvals a JOIN material_demands md ON md.id = a.demand_id JOIN sites s ON s.id = md.site_id JOIN departments d ON d.id = md.department_id
       JOIN users u ON u.id = a.actor_user_id
      WHERE ($1::uuid IS NULL OR md.site_id = $1) AND ($2::uuid IS NULL OR md.department_id = $2)
        AND ($3::date IS NULL OR (a.created_at AT TIME ZONE $5)::date >= $3) AND ($4::date IS NULL OR (a.created_at AT TIME ZONE $5)::date <= $4)
      ORDER BY a.created_at LIMIT 50001`, [siteId, departmentId, f.from ?? null, f.to ?? null, config.appTimezone]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Material demand approval history", context: f.from ? `${f.from} to ${f.to}` : "All dates",
    columns: [{ key: "demand_number", header: "Demand", width: 16 }, { key: "revision", header: "Revision", type: "number" }, { key: "site", header: "Site", width: 16 },
      { key: "department", header: "Department", width: 18 }, { key: "type", header: "Decision slot", width: 18 }, { key: "stage", header: "Stage", width: 12 },
      { key: "decision", header: "Decision", width: 12, fill: (r) => (r.decision === "APPROVED" ? FILLS.GOOD : FILLS.BAD) }, { key: "decided_by", header: "Decided by", width: 22 },
      { key: "created_at", header: "When", type: "datetime", width: 17 }, { key: "reason", header: "Reason", width: 40 }],
    rows: rows.map((r) => ({ ...r, type: TYPE[r.approval_type] ?? r.approval_type, stage: r.approval_stage === "FINAL" ? "Final" : "Initial" })) });
  return { count: rows.length };
}

async function carryForward(actor, filters, { workbook }) {
  if (!actor.permissions.has("procurement.export")) throw new ForbiddenError();
  const rows = await findAllocationReportRows(scopedSupplyChainFilters(actor, filters), MAX_ROWS + 1);
  assertRowLimit(rows);
  tableReport(workbook, {
    brand: await branding(), title: "Carry-forward allocations", sheetName: "Carry-forward allocations",
    context: "Demand allocations and current source balances. Quantities represent purchasing needs.",
    columns: [
      { key: "target_demand", header: "Target demand", width: 18 },
      { key: "target_revision", header: "Target revision", type: "number", width: 16 },
      { key: "item_name_snapshot", header: "Material", width: 29 },
      { key: "uom_code_snapshot", header: "UOM", width: 10 },
      { key: "source_type", header: "Source type", width: 29 },
      { key: "source_demand", header: "Source demand", width: 18 },
      { key: "source_ipo", header: "Source IPO", width: 18 },
      { key: "source_reference", header: "Source record ID", width: 37 },
      { key: "source_quantity", header: "Recorded source qty", type: "decimal", width: 20 },
      { key: "allocated_quantity", header: "Claimed qty", type: "decimal", width: 16 },
      { key: "status", header: "Allocation status", width: 17 },
      { key: "created_at", header: "Allocated at", type: "datetime", width: 19 },
      { key: "released_at", header: "Released at", type: "datetime", width: 19 },
      { key: "active_allocations", header: "Current source claims", type: "decimal", width: 24 },
      { key: "available_quantity", header: "Current source available", type: "decimal", width: 24 },
    ], rows,
  });
  return { count: rows.length };
}

export const providers = [
  { id: "material_demand.carry-forward-allocations", module: "material_demand", category: "PROCUREMENT",
    title: "Carry-forward allocations", confidentiality: "CONFIDENTIAL",
    description: "Active and released claims on earlier unfulfilled demand quantities, with current source balances.",
    permissions: ["procurement.export"], scopes: ["site", "department"], filters: supplyChainFilters, render: carryForward },
  { id: "material_demand.approvals", module: "material_demand", category: "PROCUREMENT", title: "Demand approval history", confidentiality: "CONFIDENTIAL",
    description: "Every management review and formal approval decision, initial and final, with who decided and when.", permissions: ["procurement.export"], scopes: ["site", "department"],
    filters: { siteId: {}, departmentId: {}, period: { default: "CURRENT_YEAR", allowAll: true, maxDays: 3660 } }, render: approvals },
];
