import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import * as controller from "./employees.controller.js";
import { employeeImportUpload } from "./employee-import.upload.js";

const router = Router();
router.use(authenticate);
router.use(requirePasswordChanged);
router.param("id", validateUuidParam("id"));

// "/me" declared before "/:id" so it is never shadowed by the generic
// param route (same pattern as gate-pass.routes.js's guard endpoints).
router.get("/me", controller.myEmployee);
// REM-02: declared before "/:id" for the same reason as "/me" — a literal
// path segment must not be shadowed by the generic UUID param route.
router.get("/status-summary", requirePermission("employees.view"), controller.statusSummary);
router.get("/sites", requirePermission("employees.create", "employees.transfer"), controller.listSites);
router.get("/import/template.xlsx", requirePermission("employees.bulk_import"), controller.importTemplate);
router.post("/import/preview", requirePermission("employees.bulk_import"), employeeImportUpload, controller.previewImport);
router.post("/import/confirm", requirePermission("employees.bulk_import"), employeeImportUpload, controller.confirmImport);

router.post("/check-duplicates", requirePermission("employees.create"), controller.checkDuplicates);
router.post("/", requirePermission("employees.create"), controller.create);
router.post("/bulk", requirePermission("employees.status_change", "employees.transfer"), controller.bulk);
router.get("/", requirePermission("employees.view"), controller.list);
router.get("/:id", requirePermission("employees.view"), controller.detail);
router.patch("/:id", requirePermission("employees.update"), controller.update);
router.post("/:id/employee-id", requirePermission("employees.id_change"), requireStepUp(), controller.changeEmployeeId);
router.get("/:id/assignments", requirePermission("employees.view"), controller.assignmentHistory);
router.post("/:id/transfer", requirePermission("employees.transfer"), controller.transfer);
router.param("assignmentId", validateUuidParam("assignmentId"));
router.post("/:id/assignments/:assignmentId/correct", requirePermission("employees.transfer"), requireStepUp(), controller.correctAssignment);
router.post("/:id/assignments/:assignmentId/reverse", requirePermission("employees.transfer"), requireStepUp(), controller.reverseTransfer);
router.post("/:id/status", requirePermission("employees.status_change"), controller.changeStatus);
router.post(
  "/:id/login/link-existing",
  requirePermission("employees.account.link_existing"),
  controller.linkExistingUser,
);
router.post("/:id/login", requirePermission("employees.account.create"), controller.createLogin);
router.post("/:id/login/reset", requirePermission("employees.account.reset"), controller.resetLoginPassword);

export default router;
