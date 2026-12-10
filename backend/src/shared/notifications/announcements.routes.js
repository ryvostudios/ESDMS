import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { asyncHandler } from "../http/async-handler.js";
import { validateUuidParam } from "../http/validate-uuid-param.js";
import * as svc from "./announcements.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
const router = Router();
router.use(authenticate);
router.param("id", validateUuidParam("id"));
router.get("/", reply((req) => svc.current(req.user)));
router.get("/manage", reply((req) => svc.manageList(req.user)));
router.post("/", reply((req) => svc.create(req.user, req.body)));
router.patch("/:id", reply((req) => svc.update(req.user, req.params.id, req.body)));
router.post("/:id/publish", reply((req) => svc.publish(req.user, req.params.id, req.body)));
router.post("/:id/archive", reply((req) => svc.archive(req.user, req.params.id)));
export default router;
