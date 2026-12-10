import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import * as svc from "./backup.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
const scopeSchema = z.object({ permissions: z.array(z.string().max(80)).max(60), siteId: z.string().uuid().nullable().optional(), departmentId: z.string().uuid().nullable().optional() }).strict();

const router = Router();
router.use(authenticate, requirePasswordChanged);
router.param("id", validateUuidParam("id"));
router.get("/", requirePermission("backup.view"), reply(() => svc.overview()));
router.get("/runs", requirePermission("backup.view"), reply((req) => svc.history(req.query)));
router.get("/schedules", requirePermission("backup.view", "notifications.manage"), reply((req) => svc.schedules(req.user)));
router.put("/schedules/:job", requirePermission("backup.configure", "notifications.manage"), reply((req) => svc.saveSchedule(req.user, String(req.params.job).slice(0, 60), req.body)));
router.put("/settings", requirePermission("backup.configure"), reply((req) => svc.saveSettings(req.user, req.body)));
router.get("/archive-scope", requirePermission("backup.configure"), reply(() => svc.archiveScope()));
// Widening what the archive identity can read is sensitive: step-up required.
router.put("/archive-scope", requirePermission("backup.configure"), requireStepUp(), reply((req) => {
  const r = scopeSchema.safeParse(req.body ?? {});
  if (!r.success) throw new ValidationError("Invalid archive scope.");
  return svc.setArchiveScope(req.user, r.data);
}));
router.post("/destinations", requirePermission("backup.destinations.manage"), requireStepUp(), reply((req) => svc.addDestination(req.user, req.body)));
router.patch("/destinations/:id", requirePermission("backup.destinations.manage"), reply((req) => svc.updateDestination(req.user, req.params.id, req.body)));
router.post("/destinations/:id/remove", requirePermission("backup.destinations.manage"), requireStepUp(), reply((req) => svc.removeDestination(req.user, req.params.id)));
router.post("/destinations/:id/test", requirePermission("backup.destinations.manage"), reply((req) => svc.testDestination(req.user, req.params.id)));
router.post("/runs", requirePermission("backup.run"), reply((req) => svc.requestBackup(req.user, req.body)));
router.post("/runs/:id/retry", requirePermission("backup.retry"), reply((req) => svc.retryRun(req.user, req.params.id)));
router.post("/runs/:id/cancel", requirePermission("backup.run"), reply((req) => svc.cancelRun(req.user, req.params.id)));
router.post("/runs/:id/verify", requirePermission("backup.verify"), reply((req) => svc.requestVerification(req.user, req.params.id)));
router.get("/runs/:id/download", requirePermission("backup.archive.download", "backup.recovery.download"), requireStepUp(), asyncHandler((req, res) => svc.streamPackage(req.user, req.params.id, res)));
router.post("/runs/:id/restore-test", requirePermission("backup.recovery.authorize"), requireStepUp(), reply((req) => svc.recordRestoreTest(req.user, req.params.id, req.body)));
router.post("/runs/:id/authorize-recovery", requirePermission("backup.recovery.authorize"), requireStepUp({ requireMfa: true }), reply((req) => svc.authorizeRecovery(req.user, req.params.id, req.body)));
router.get("/retention", requirePermission("backup.retention.manage"), reply(() => svc.retentionPlan()));
router.post("/retention/apply", requirePermission("backup.retention.manage"), requireStepUp(), reply((req) => svc.applyRetention(req.user)));
router.get("/audit", requirePermission("backup.audit.view"), reply(() => svc.auditHistory()));
export default router;
