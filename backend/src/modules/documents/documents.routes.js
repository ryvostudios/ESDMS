import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import { documentUpload } from "./document.upload.js";
import * as controller from "./documents.controller.js";

// mergeParams — mounted at both /api/v1/me/documents (self) and
// /api/v1/employees/:id/documents (HR/management), same pattern and
// reasoning as profile.routes.js.
const router = Router({ mergeParams: true });
router.use(authenticate);
router.use(requirePasswordChanged);
router.param("id", validateUuidParam("id"));
router.param("documentId", validateUuidParam("documentId"));
router.param("documentTypeId", validateUuidParam("documentTypeId"));
router.param("requestId", validateUuidParam("requestId"));

router.get("/", controller.list);
router.get("/versions/:documentTypeId", controller.versions);
router.post("/", documentUpload, controller.upload);
router.get("/:documentId/download", controller.download);
router.post("/:documentId/verify", requirePermission("employee_documents.verify"), controller.verify);
router.post("/:documentId/withdraw", requirePermission("employee_documents.withdraw"), requireStepUp(), controller.withdraw);

router.get("/requests", controller.pendingRequests);
router.post("/requests", requirePermission("employee_documents.manage"), controller.requestDocument);
router.delete("/requests/:requestId", requirePermission("employee_documents.manage"), controller.cancelRequest);

// V2.1 Phase A recycle bin (documents only), mounted at /api/v1/recycle-bin.
export const recycleBinRouter = Router();
recycleBinRouter.use(authenticate);
recycleBinRouter.use(requirePasswordChanged);
recycleBinRouter.param("itemId", validateUuidParam("itemId"));
recycleBinRouter.get("/", requirePermission("employee_documents.withdraw"), controller.recycleBin);
recycleBinRouter.post("/:itemId/restore", requirePermission("employee_documents.withdraw"), requireStepUp(), controller.restoreFromRecycleBin);

export default router;
