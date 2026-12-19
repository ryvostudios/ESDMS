import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import * as roles from "./roles.service.js";

const router = Router();
const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
const VIEW = ["roles.view", "roles.manage"];

router.use(authenticate);
router.param("id", validateUuidParam("id"));
router.get("/", requirePermission(...VIEW), reply((req) => roles.listRoles(req.user)));
router.get("/catalog", requirePermission(...VIEW), reply((req) => roles.permissionCatalog(req.user)));
router.get("/templates", requirePermission(...VIEW), reply((req) => roles.listTemplates(req.user)));
router.post("/preview", requirePermission(...VIEW), reply((req) => roles.previewEffective(req.user, roles.parse(roles.previewSchema, req.body))));
router.get("/:id", requirePermission(...VIEW), reply((req) => roles.getRole(req.user, req.params.id)));
router.post("/", requirePermission("roles.manage"), requireStepUp(), reply((req) => roles.createRole(req.user, roles.parse(roles.roleInputSchema, req.body))));
router.put("/:id", requirePermission("roles.manage"), requireStepUp(), reply((req) => roles.updateRole(req.user, req.params.id, roles.parse(roles.roleUpdateSchema, req.body))));
router.post("/:id/archive", requirePermission("roles.manage"), requireStepUp(), reply((req) => roles.setRoleArchived(req.user, req.params.id, true)));
router.post("/:id/restore", requirePermission("roles.manage"), requireStepUp(), reply((req) => roles.setRoleArchived(req.user, req.params.id, false)));
export default router;
