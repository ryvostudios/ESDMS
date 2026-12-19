import { resolveSupplyChainScope } from "../authorization/supply-chain-scope.js";
import { NotFoundError } from "../errors/app-error.js";

export const supplyChainFilters = {
  siteId: {}, departmentId: {}, search: {},
  period: { default: "CURRENT_YEAR", allowAll: true, maxDays: 3660 },
};

export function scopedSupplyChainFilters(actor, filters) {
  const { tier, siteId, departmentId } = resolveSupplyChainScope(actor);
  if (tier !== "ALL" && (!siteId || (filters.siteId && filters.siteId !== siteId))) throw new NotFoundError("Record not found.");
  if (tier === "OWN" && (!departmentId || (filters.departmentId && filters.departmentId !== departmentId))) throw new NotFoundError("Record not found.");
  return [
    tier === "ALL" ? filters.siteId ?? null : siteId,
    tier === "OWN" ? departmentId : filters.departmentId ?? null,
    filters.from ?? null,
    filters.to ?? null,
    filters.search ? `%${filters.search.replace(/[%_\\]/g, "\\$&")}%` : null,
  ];
}
