import { Router } from "express";
import pool from "../../config/database.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { hasCompanyWideAttendance } from "./attendance.authorization.js";
import * as sheet from "./attendance-sheet.service.js";
import * as corrections from "./attendance-corrections.service.js";
import * as evidence from "./attendance-evidence.service.js";
import { evidenceUpload } from "./attendance-evidence.upload.js";
import * as insights from "./attendance-insights.service.js";
import * as settings from "./attendance-config.service.js";
import { buildReport } from "./attendance-reports.service.js";
import { exportSlot } from "../../shared/reports/center.service.js";

const router = Router();
const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
const VIEW = [
  "attendance.view_department", "attendance.view_site", "attendance.view_all", "attendance.mark", "attendance.finalize",
  "attendance.correct", "attendance.corrections.review", "attendance.eligibility.manage", "attendance.policy.manage",
  "attendance.export", "attendance.audit.view",
];
const ANY = [...VIEW, "attendance.self.view"];

router.use(authenticate);
router.param("id", validateUuidParam("id"));
router.param("attachmentId", validateUuidParam("attachmentId"));

router.get("/sites", requirePermission(...VIEW), reply(async (req) => (await pool.query(
  "SELECT id, name, code FROM sites WHERE is_active AND ($1::uuid IS NULL OR id = $1) ORDER BY name",
  [hasCompanyWideAttendance(req.user) ? null : req.user.siteId],
)).rows));

// Daily sheet
router.get("/sheet", requirePermission(...VIEW), reply((req) => sheet.getSheet(req.user, req.query)));
router.put("/sheet", requirePermission("attendance.mark"), reply((req) => sheet.saveDraft(req.user, req.body)));
router.post("/sheet/finalize", requirePermission("attendance.finalize"), reply((req) => sheet.finalize(req.user, req.body)));
router.post("/sheet/reopen", requirePermission("attendance.reopen"), requireStepUp(), reply((req) => sheet.reopen(req.user, req.body)));
router.get("/overview", requirePermission(...VIEW), reply((req) => insights.overview(req.user, req.query)));

// Employee self-service
router.get("/me", requirePermission("attendance.self.view"), reply((req) => insights.myAttendance(req.user, req.query)));
router.post("/me/corrections", requirePermission("attendance.self.correct"), reply((req) => corrections.requestCorrection(req.user, req.body)));
router.post("/me/corrections/:id/withdraw", requirePermission("attendance.self.correct"), reply((req) => corrections.withdrawCorrection(req.user, req.params.id)));

// Corrections and amendments
router.get("/corrections", requirePermission("attendance.corrections.review", "attendance.audit.view"), reply((req) => corrections.listCorrections(req.user, req.query)));
router.get("/corrections/:id/evidence", requirePasswordChanged, requirePermission("attendance.self.view", "attendance.corrections.review"),
  reply((req) => evidence.listEvidence(req.user, req.params.id)));
router.get("/corrections/:id/evidence/:attachmentId", requirePasswordChanged, requirePermission("attendance.self.view", "attendance.corrections.review"),
  asyncHandler(async (req, res) => {
    const file = await evidence.readEvidence(req.user, req.params.id, req.params.attachmentId);
    const extension = file.mimeType === "image/png" ? "png" : "jpg";
    res.set({
      "Content-Type": file.mimeType,
      "Content-Disposition": `attachment; filename="attendance-evidence.${extension}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    }).send(file.buffer);
  }));
router.post("/corrections/:id/evidence", requirePasswordChanged, requirePermission("attendance.self.correct"), evidenceUpload,
  reply((req) => evidence.addEvidence(req.user, req.params.id, req.file)));
router.delete("/corrections/:id/evidence/:attachmentId", requirePasswordChanged, requirePermission("attendance.self.correct"),
  reply((req) => evidence.removeEvidence(req.user, req.params.id, req.params.attachmentId)));
router.post("/corrections/:id/decide", requirePermission("attendance.corrections.review"), reply((req) => corrections.decideCorrection(req.user, req.params.id, req.body)));
router.post("/records/:id/amend", requirePermission("attendance.correct"), reply((req) => corrections.amendRecord(req.user, req.params.id, req.body)));
router.get("/records/:id/history", requirePermission("attendance.audit.view", "attendance.correct"), reply((req) => corrections.recordHistory(req.user, req.params.id)));

// Configuration (HR business policy)
router.get("/statuses", requirePermission(...ANY), reply(() => settings.statuses()));
router.post("/statuses", requirePermission("attendance.policy.manage"), reply((req) => settings.createStatus(req.user, req.body)));
router.put("/statuses/:id", requirePermission("attendance.policy.manage"), reply((req) => settings.updateStatus(req.user, req.params.id, req.body)));
router.get("/policy", requirePermission(...VIEW), reply((req) => settings.getPolicy(req.user, typeof req.query.siteId === "string" ? req.query.siteId : null)));
router.put("/policy", requirePermission("attendance.policy.manage"), reply((req) => settings.updatePolicy(req.user, req.body)));
router.get("/holidays", requirePermission(...ANY), reply((req) => settings.listHolidays(req.user, Number(req.query.year) || new Date().getUTCFullYear())));
router.post("/holidays", requirePermission("attendance.policy.manage"), reply((req) => settings.addHoliday(req.user, req.body)));
router.delete("/holidays/:id", requirePermission("attendance.policy.manage"), reply((req) => settings.removeHoliday(req.user, req.params.id)));
router.get("/eligibility", requirePermission("attendance.eligibility.manage"), reply((req) => settings.listEligibility(req.user, typeof req.query.siteId === "string" ? req.query.siteId : null)));
router.post("/eligibility/enroll", requirePermission("attendance.eligibility.manage"), reply((req) => settings.enroll(req.user, req.body)));
router.post("/eligibility/end", requirePermission("attendance.eligibility.manage"), reply((req) => settings.endEligibility(req.user, req.body)));

// Excel reports (attendance.export, or an employee's own report).
router.get("/reports/:key", requirePermission("attendance.export", "attendance.self.view"), exportSlot, asyncHandler(async (req, res) => {
  const { buffer, filename } = await buildReport(req.user, req.params.key, req.query);
  res.set({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store",
  });
  res.send(buffer);
}));

export default router;
