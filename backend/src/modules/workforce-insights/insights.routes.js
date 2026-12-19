import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { calendar } from "./calendar.service.js";
import { buildInsightReport, INSIGHT_REPORTS } from "./insights-reports.service.js";
import { filterOptions, overview, people } from "./overview.service.js";
import { setupExceptions } from "./setup.service.js";
import { listThresholds, setThreshold } from "./staffing.service.js";
import { exportSlot } from "../../shared/reports/center.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});

const router = Router();
router.use(authenticate, requirePasswordChanged);
router.get("/filters", requirePermission("workforce_insights.overview"), reply((req) => filterOptions(req.user)));
router.get("/overview", requirePermission("workforce_insights.overview"), reply((req) => overview(req.user, req.query)));
router.get("/overview/people", requirePermission("workforce_insights.overview"), reply((req) => people(req.user, req.query)));
router.get("/calendar", requirePermission("workforce_insights.calendar"), reply((req) => calendar(req.user, req.query)));
router.get("/setup", requirePermission("workforce_insights.setup"), reply((req) => setupExceptions(req.user, req.query)));
router.get("/staffing", requirePermission("workforce_insights.staffing.manage", "workforce_insights.calendar"), reply((req) => listThresholds(req.user, req.query)));
router.put("/staffing", requirePermission("workforce_insights.staffing.manage"), reply((req) => setThreshold(req.user, req.body)));
router.get("/reports", requirePermission("workforce_insights.export"), reply(() => INSIGHT_REPORTS));
router.get("/reports/:key", requirePermission("workforce_insights.export"), exportSlot, asyncHandler(async (req, res) => {
  const { buffer, filename } = await buildInsightReport(req.user, req.params.key, req.query);
  res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" });
  res.send(buffer);
}));

export default router;
