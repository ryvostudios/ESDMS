import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePasswordChanged } from "../authorization/require-password-changed.js";
import { asyncHandler } from "../http/async-handler.js";
import { list, summary } from "./actions.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});
const router = Router();
router.use(authenticate, requirePasswordChanged);
router.get("/", reply((req) => list(req.user, req.query)));
router.get("/summary", reply((req) => summary(req.user)));
export default router;
