import pool from "../../config/database.js";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { assertRowLimit, MAX_ROWS } from "../../shared/reports/filters.js";
import { scopedSupplyChainFilters, supplyChainFilters } from "../../shared/reports/supply-chain-filters.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { getPreviousPurchasePrices } from "../ipo/ipo.service.js";
import { comparePrices } from "./price-comparison.js";

const FINANCIAL = ["procurement.view_prices", "procurement.pricing", "procurement.purchase"];
const baseColumns = [
  { key: "demand_number", header: "Demand", width: 19 },
  { key: "demand_revision", header: "Demand revision", type: "number", width: 16 },
  { key: "item_name_snapshot", header: "Material", width: 30 },
  { key: "uom_code_snapshot", header: "UOM", width: 10 },
  { key: "currency", header: "Currency", width: 11 },
  { key: "version", header: "Pricing version", type: "number", width: 16 },
  { key: "estimated_unit_price", header: "Estimate / unit", type: "money", width: 17 },
];

async function priceRows(actor, filters, latestOnly) {
  if (!actor.permissions.has("procurement.export") || !FINANCIAL.some((code) => actor.permissions.has(code))) throw new ForbiddenError();
  const bounds = scopedSupplyChainFilters(actor, filters);
  const { rows } = await pool.query(
    `SELECT md.demand_number, p.demand_revision, p.version, p.currency, p.status,
            p.created_at, p.submitted_at, author.full_name AS author, submitter.full_name AS submitter,
            mdl.item_name_snapshot, mdl.uom_code_snapshot, dmc.company_item_id, lines.estimated_unit_price,
            latest.version AS current_version, current_line.estimated_unit_price AS current_unit_price,
            CASE WHEN bound.id IS NOT NULL THEN bound.ipo_number END AS authorizing_ipo,
            approval.final_decisions
       FROM material_demand_pricing p
       JOIN material_demands md ON md.id = p.demand_id
       JOIN users author ON author.id = p.created_by_user_id
       LEFT JOIN users submitter ON submitter.id = p.submitted_by_user_id
       JOIN material_demand_pricing_lines lines ON lines.pricing_id = p.id
       JOIN material_demand_lines mdl ON mdl.id = lines.demand_line_id
       JOIN department_material_catalog dmc ON dmc.id = mdl.catalog_entry_id
       LEFT JOIN LATERAL (
         SELECT id, version FROM material_demand_pricing newest
          WHERE newest.demand_id = md.id AND newest.demand_revision = md.revision
            AND ($6::boolean OR newest.status = 'SUBMITTED')
          ORDER BY newest.version DESC LIMIT 1
       ) latest ON true
       LEFT JOIN material_demand_pricing_lines current_line ON current_line.pricing_id = latest.id AND current_line.demand_line_id = mdl.id
       LEFT JOIN ipos bound ON bound.pricing_id = p.id AND bound.status <> 'CANCELLED'
       LEFT JOIN LATERAL (
         SELECT string_agg(a.approval_type || ' ' || a.decision, '; ' ORDER BY a.created_at, a.id) AS final_decisions
           FROM material_demand_approvals a WHERE a.pricing_id = p.id AND a.approval_stage = 'FINAL'
       ) approval ON NOT $7::boolean
      WHERE ($1::uuid IS NULL OR md.site_id = $1) AND ($2::uuid IS NULL OR md.department_id = $2)
        AND ($3::date IS NULL OR COALESCE(p.submitted_at, p.updated_at) >= $3::date)
        AND ($4::date IS NULL OR COALESCE(p.submitted_at, p.updated_at) < $4::date + interval '1 day')
        AND ($5::text IS NULL OR md.demand_number ILIKE $5 OR mdl.item_name_snapshot ILIKE $5)
        AND ($6::boolean OR p.status = 'SUBMITTED')
        AND (NOT $7::boolean OR p.id = latest.id)
      ORDER BY md.demand_number, p.demand_revision, p.version, mdl.line_no LIMIT ${MAX_ROWS + 1}`,
    [...bounds, actor.permissions.has("procurement.pricing"), latestOnly],
  );
  assertRowLimit(rows);
  return rows;
}

async function renderHistory(actor, filters, { workbook }) {
  const rows = await priceRows(actor, filters, false);
  tableReport(workbook, {
    brand: await branding(), title: "Pricing revision history", sheetName: "Pricing revisions",
    context: "Recorded estimates by version. Latest estimate reflects current access.",
    columns: [
      ...baseColumns,
      { key: "status", header: "Pricing status", width: 16 },
      { key: "author", header: "Version created by", width: 23 },
      { key: "created_at", header: "Version created", type: "datetime", width: 19 },
      { key: "submitter", header: "Submitted by", width: 23 },
      { key: "submitted_at", header: "Submitted", type: "datetime", width: 19 },
      { key: "current_version", header: "Latest visible version", type: "number", width: 21 },
      { key: "current_unit_price", header: "Latest visible estimate", type: "money", width: 24 },
      { key: "final_decisions", header: "Recorded final decisions", width: 38 },
      { key: "authorizing_ipo", header: "Active IPO reference", width: 21 },
    ], rows,
  });
  return { count: rows.length };
}

async function renderComparison(actor, filters, { workbook }) {
  const rows = await priceRows(actor, filters, true);
  const prior = await getPreviousPurchasePrices(actor, [...new Set(rows.map((row) => row.company_item_id).filter(Boolean))]);
  const comparisons = rows.map((row) => {
    const purchase = prior.get(row.company_item_id);
    const comparison = comparePrices({ estimatedUnitPrice: row.estimated_unit_price, previousUnitPrice: purchase?.actual_unit_price });
    return {
      ...row, previous_price: purchase?.actual_unit_price, previous_date: purchase?.purchased_at, previous_ipo: purchase?.ipo_number,
      difference: comparison?.difference,
      change_ratio: comparison?.percentageDifference == null ? null : Number(comparison.percentageDifference) / 100,
      direction: comparison?.direction,
    };
  });
  tableReport(workbook, {
    brand: await branding(), title: "Previous-price comparison", sheetName: "Price comparison",
    context: "Latest visible estimates compared with the latest eligible actual purchase at export time.",
    columns: [
      ...baseColumns,
      { key: "previous_price", header: "Previous actual / unit", type: "money", width: 22 },
      { key: "previous_date", header: "Previous purchase", type: "datetime", width: 20 },
      { key: "previous_ipo", header: "Previous IPO", width: 19 },
      { key: "difference", header: "Difference / unit", type: "money", width: 19 },
      { key: "change_ratio", header: "Change (%)", type: "percent", width: 14 },
      { key: "direction", header: "Direction", width: 14 },
    ], rows: comparisons,
  });
  return { count: rows.length };
}

const pricingReport = (key, title, description, render) => ({
  id: `procurement.${key}`, module: "procurement", category: "PROCUREMENT", title, description,
  confidentiality: "RESTRICTED", permissions: FINANCIAL, requires: ["procurement.export"],
  scopes: ["site", "department"], filters: supplyChainFilters, render,
});

export const pricingHistoryProviders = [
  pricingReport("pricing-revisions", "Pricing revision history", "Recorded pricing versions, estimates, submission history and approval references.", renderHistory),
  pricingReport("previous-price-comparison", "Previous-price comparison", "Compare the latest visible estimate with the most recent eligible recorded purchase.", renderComparison),
];
