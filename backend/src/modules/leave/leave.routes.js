import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { NotFoundError } from "../../shared/errors/app-error.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { safeExportFilename } from "../../shared/reports/excel-safety.js";
import { uploadedWorkbook, xlsxUpload } from "../../shared/reports/xlsx-import.js";
import * as config from "./leave-config.service.js";
import * as requests from "./leave-requests.service.js";
import { buildLeaveReport, LEAVE_REPORTS } from "./leave-reports.service.js";
import { bodyOf, extractFiles, leaveFiles } from "./leave.upload.js";
import { exportSlot } from "../../shared/reports/center.service.js";

const reply = (fn, status = 200) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(status).json({ success: true, data: await fn(req) });
});
const file = (fn) => asyncHandler(async (req, res) => {
  const { buffer, filename, mimeType } = await fn(req);
  res.set({ "Content-Type": mimeType ?? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${filename.replace(/["\\\r\n]/g, "_")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  res.send(buffer);
});

// /api/v1/leave-types — categories and their versioned rules.
const typeRouter = Router();
typeRouter.use(authenticate, requirePasswordChanged);
typeRouter.param("typeId", validateUuidParam("typeId"));
typeRouter.get("/", requirePermission("leave.manage", "leave.self.create", "leave.approve", "leave.view", "leave.review", "leave.allocate"), reply((req) => config.listTypes(req.user)));
typeRouter.post("/", requirePermission("leave.manage"), reply((req) => config.createType(req.user, req.body), 201));
typeRouter.patch("/:typeId", requirePermission("leave.manage"), reply((req) => config.updateType(req.user, req.params.typeId, req.body)));
typeRouter.post("/:typeId/versions", requirePermission("leave.manage"), reply((req) => config.addVersion(req.user, req.params.typeId, req.body), 201));

// /api/v1/employees/:id/leave and /api/v1/me/leave.
const requestRouter = Router({ mergeParams: true });
requestRouter.use(authenticate, requirePasswordChanged);
requestRouter.param("id", validateUuidParam("id"));
requestRouter.param("requestId", validateUuidParam("requestId"));
const target = (req) => {
  const id = req.params.id || req.user.employeeId;
  if (!id) throw new NotFoundError("No Employee record is linked to your account.");
  return id;
};
requestRouter.get("/", reply((req) => requests.listForEmployee(req.user, target(req))));
requestRouter.post("/", leaveFiles, reply((req) => requests.submit(req.user, target(req), bodyOf(req), extractFiles(req)), 201));
requestRouter.post("/preview", reply((req) => requests.preview(req.user, target(req), req.body)));
requestRouter.get("/balances", reply((req) => config.balances(req.user, target(req))));
requestRouter.get("/ledger", reply((req) => config.ledger(req.user, target(req), req.query.leaveTypeId)));
requestRouter.post("/opening-balance", reply((req) => config.recordOpening(req.user, target(req), req.body), 201));
requestRouter.post("/adjust", reply((req) => config.adjustBalance(req.user, target(req), req.body), 201));
requestRouter.post("/:requestId/cancel", reply((req) => requests.withdraw(req.user, req.params.requestId)));
requestRouter.post("/:requestId/request-cancellation", reply((req) => requests.requestCancellation(req.user, req.params.requestId, req.body)));
requestRouter.post("/:requestId/respond", reply((req) => requests.respond(req.user, req.params.requestId, req.body)));

// /api/v1/leave — review workspace, conversation, attachments, administration.
const approvalRouter = Router();
approvalRouter.use(authenticate, requirePasswordChanged);
approvalRouter.post("/adjustments/bulk", requirePermission("leave.adjust"), reply((req) => config.bulkAdjust(req.user, req.body)));
approvalRouter.param("requestId", validateUuidParam("requestId"));
approvalRouter.param("attachmentId", validateUuidParam("attachmentId"));
approvalRouter.get("/pending", requirePermission("leave.approve"), reply((req) => requests.pendingLegacy(req.user)));
approvalRouter.get("/queue", reply((req) => requests.queue(req.user, req.query)));
approvalRouter.get("/requests/:requestId", reply((req) => requests.detail(req.user, req.params.requestId)));
approvalRouter.get("/requests/:requestId/reviewers", reply((req) => requests.eligibleReviewers(req.user, req.params.requestId, req.query.search ?? "")));
approvalRouter.post("/requests/:requestId/request-info", reply((req) => requests.requestInfo(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/messages", reply((req) => requests.postMessage(req.user, req.params.requestId, req.body), 201));
approvalRouter.post("/requests/:requestId/transfer", reply((req) => requests.transfer(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/return", reply((req) => requests.returnToHr(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/approve", reply((req) => requests.approve(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/reject", reply((req) => requests.reject(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/cancellation", reply((req) => requests.decideCancellation(req.user, req.params.requestId, req.body)));
approvalRouter.post("/requests/:requestId/attachments", leaveFiles, reply(async (req) => {
  const [one] = extractFiles(req);
  if (!one) throw new NotFoundError("No file was provided.");
  return requests.addAttachment(req.user, req.params.requestId, one, { internal: req.body?.internal === "true" });
}, 201));
approvalRouter.get("/requests/:requestId/attachments/:attachmentId", file((req) => requests.downloadAttachment(req.user, req.params.requestId, req.params.attachmentId)));
approvalRouter.post("/:requestId/decide", requirePermission("leave.approve"), reply((req) => requests.decideLegacy(req.user, req.params.requestId, req.body)));

approvalRouter.post("/allocations/preview", requirePermission("leave.allocate"), reply((req) => config.allocate(req.user, req.body, { apply: false })));
approvalRouter.post("/allocations/apply", requirePermission("leave.allocate"), reply((req) => config.allocate(req.user, req.body, { apply: true })));
approvalRouter.get("/balances", reply((req) => config.balanceList(req.user, req.query)));
approvalRouter.get("/settings", requirePermission("leave.manage", "leave.review", "leave.approve"), reply(() => config.getSettings()));
approvalRouter.put("/settings", requirePermission("leave.manage"), reply((req) => config.updateSettings(req.user, req.body)));
approvalRouter.get("/opening-balances/template", requirePermission("leave.opening_balance.manage"),
  file(async () => ({ buffer: await config.openingTemplate(), filename: safeExportFilename("leave_opening_balances_template", "xlsx") })));
approvalRouter.post("/opening-balances/import", requirePermission("leave.opening_balance.manage"), xlsxUpload,
  reply((req) => config.importOpening(req.user, uploadedWorkbook(req), { apply: req.query.mode === "apply" })));
approvalRouter.get("/reports", reply((req) => LEAVE_REPORTS.filter((r) => req.user.permissions.has("leave.export") || r.self)));
approvalRouter.get("/reports/:key", exportSlot, file((req) => buildLeaveReport(req.user, req.params.key, req.query)));

export { typeRouter, requestRouter, approvalRouter };
