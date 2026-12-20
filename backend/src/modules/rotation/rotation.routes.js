import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { NotFoundError } from "../../shared/errors/app-error.js";
import { safeExportFilename } from "../../shared/reports/excel-safety.js";
import { uploadedWorkbook, xlsxUpload } from "../../shared/reports/xlsx-import.js";
import * as service from "./rotation-entitlements.service.js";
import { buildRotationReport, ROTATION_REPORTS } from "./rotation-reports.service.js";
import { exportSlot } from "../../shared/reports/center.service.js";

const reply = (fn, status = 200) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(status).json({ success: true, data: await fn(req) });
});
const xlsx = (fn) => asyncHandler(async (req, res) => {
  const { buffer, filename } = await fn(req);
  res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" });
  res.send(buffer);
});

// /api/v1/rotation-policies — HR-managed policies and their versions.
const policyRouter = Router();
policyRouter.use(authenticate, requirePasswordChanged);
policyRouter.param("policyId", validateUuidParam("policyId"));
policyRouter.get("/", requirePermission("rotation.manage", "rotation.view", "rotation.assign"), reply(() => service.listPolicies()));
policyRouter.post("/", requirePermission("rotation.manage"), reply((req) => service.createPolicy(req.user, req.body), 201));
policyRouter.post("/simulate", requirePermission("rotation.manage", "rotation.assign"), reply((req) => service.simulatePolicy(req.body)));
policyRouter.get("/:policyId/threshold-history", requirePermission("rotation.manage"), reply(req => service.thresholdHistory(req.user, req.params.policyId)));
policyRouter.patch("/:policyId", requirePermission("rotation.manage"), reply((req) => service.updatePolicy(req.user, req.params.policyId, req.body)));
policyRouter.post("/:policyId/versions", requirePermission("rotation.manage"), reply((req) => service.addVersion(req.user, req.params.policyId, req.body), 201));

// /api/v1/employees/:id/rotation and /api/v1/me/rotation. Self access needs
// rotation.self.view; everything else is checked per action in the service.
const statusRouter = Router({ mergeParams: true });
statusRouter.use(authenticate, requirePasswordChanged);
statusRouter.param("id", validateUuidParam("id"));
const target = (req) => {
  const id = req.params.id || req.user.employeeId;
  if (!id) throw new NotFoundError("No Employee record is linked to your account.");
  return id;
};
statusRouter.get("/", reply((req) => service.status(req.user, target(req))));
statusRouter.get("/ledger", reply((req) => service.ledger(req.user, target(req))));
statusRouter.post("/adjust", reply((req) => service.adjustBalance(req.user, target(req), req.body), 201));
statusRouter.post("/enrollment", reply((req) => service.enroll(req.user, target(req), req.body), 201));
statusRouter.post("/opening-balance", reply((req) => service.confirmOpening(req.user, target(req), req.body), 201));
statusRouter.post("/accrual/run", reply((req) => service.runAccrualFor(req.user, target(req))));

// /api/v1/rotation — HR workspace.
const workspaceRouter = Router();
workspaceRouter.use(authenticate, requirePasswordChanged);
workspaceRouter.post("/adjustments/bulk", requirePermission("rotation.adjust"), reply((req) => service.bulkAdjust(req.user, req.body)));
workspaceRouter.param("lotId", validateUuidParam("lotId"));
workspaceRouter.get("/balances", requirePermission("rotation.view"), reply((req) => service.balances(req.user, req.query)));
workspaceRouter.post("/lots/:lotId/resolve", requirePermission("rotation.adjust"), reply((req) => service.resolveReconciliation(req.user, req.params.lotId, req.body)));
workspaceRouter.get("/opening-balances/template", requirePermission("rotation.opening_balance.manage"),
  xlsx(async () => ({ buffer: await service.openingTemplate(), filename: safeExportFilename("rotation_opening_balances_template", "xlsx") })));
workspaceRouter.post("/opening-balances/import", requirePermission("rotation.opening_balance.manage"), xlsxUpload,
  reply((req) => service.importOpening(req.user, uploadedWorkbook(req), { apply: req.query.mode === "apply" })));
workspaceRouter.get("/reports", reply((req) => ROTATION_REPORTS.filter((r) => req.user.permissions.has("rotation.export") || r.self)));
workspaceRouter.get("/reports/:key", exportSlot, xlsx((req) => buildRotationReport(req.user, req.params.key, req.query)));

export { policyRouter, statusRouter, workspaceRouter };
