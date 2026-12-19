import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePasswordChanged } from "../authorization/require-password-changed.js";
import { asyncHandler } from "../http/async-handler.js";
import { validateUuidParam } from "../http/validate-uuid-param.js";
import * as center from "./center.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
// Files are generated on request and streamed; nothing is stored.
const file = (fn) => asyncHandler(async (req, res) => {
  const { buffer, filename, contentType, exportId } = await fn(req);
  res.set({ "Content-Type": contentType, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store", "X-Export-Reference": exportId });
  res.status(200).send(buffer);
});

const router = Router();
router.use(authenticate, requirePasswordChanged);
router.param("id", validateUuidParam("id"));
router.get("/catalog", reply((req) => center.catalog(req.user)));
router.get("/options", reply((req) => center.options(req.user)));
router.get("/options/employees", reply((req) => center.employeeOptions(req.user, req.query)));
router.post("/exports", file((req) => center.runExport(req.user, req.body)));
router.get("/exports", reply((req) => center.history(req.user, req.query)));
router.post("/exports/:id/rerun", file((req) => center.rerun(req.user, req.params.id)));
router.get("/saved", reply((req) => center.savedList(req.user)));
router.post("/saved", reply((req) => center.saveConfig(req.user, req.body)));
router.post("/saved/:id/archive", reply((req) => center.archiveConfig(req.user, req.params.id)));
router.post("/saved/:id/run", file((req) => center.runSaved(req.user, req.params.id)));
export default router;
