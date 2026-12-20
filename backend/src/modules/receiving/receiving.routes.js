import { Router } from "express";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import { voidReceipt } from "./receiving.service.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import * as controller from "./receiving.controller.js";

const router = Router();

router.use(authenticate);
router.param("id", validateUuidParam("id"));

// requirePermission is only the coarse action gate. Department/site scope —
// including the deliberate split between ordinary department receiving and
// Admin temporary custody — is enforced in the service on the actual record,
// so a caller who knows another department's id gains nothing here.
router.get("/challans", requirePermission("receiving.view"), controller.listDeliveries);
router.get("/challans/:id", requirePermission("receiving.view"), controller.deliveryDetail);
router.post(
  "/challans/:id/receipts",
  requirePermission("receiving.receive", "receiving.fallback_receive"),
  controller.recordReceipt,
);
router.get("/receipts", requirePermission("receiving.view"), controller.listReceipts);
router.get("/receipts/:id", requirePermission("receiving.view"), controller.receiptDetail);
router.post("/receipts/:id/handover", requirePermission("receiving.receive"), controller.acknowledgeHandover);
router.post("/receipts/:id/confirm", requirePermission("receiving.confirm"), controller.confirmReceipt);
router.post("/receipts/:id/void", requirePermission("receiving.confirm"), requireStepUp(), asyncHandler(async (req, res) => {
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (reason.length < 5 || reason.length > 500) throw new ValidationError("Give a reason of 5–500 characters.");
  res.status(200).json({ success: true, data: await voidReceipt(req.user, req.params.id, { reason }) });
}));

export default router;
