import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import * as it from "./it-authority.service.js";

const router = Router();
const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});

router.use(authenticate);
router.param("id", validateUuidParam("id"));
router.get("/", requirePermission("it_authority.request", "it_authority.approve"), reply((req) => it.overview(req.user)));
router.post("/requests", requirePermission("it_authority.request"), reply((req) => it.requestAuthority(req.user, it.parse(it.requestSchema, req.body))));
router.post("/requests/:id/approve", requirePermission("it_authority.approve"), requireStepUp(), reply((req) => it.approve(req.user, req.params.id, it.parse(it.decisionSchema, req.body))));
router.post("/requests/:id/reject", requirePermission("it_authority.approve"), requireStepUp(), reply((req) => it.reject(req.user, req.params.id, it.parse(it.decisionSchema, req.body))));
router.post("/requests/:id/withdraw", requirePermission("it_authority.request"), reply((req) => it.reject(req.user, req.params.id, it.parse(it.decisionSchema, req.body), "CANCELLED")));
router.post("/revoke", requirePermission("it_authority.approve"), requireStepUp(), reply((req) => it.revoke(req.user, it.parse(it.revokeSchema, req.body))));
export default router;
