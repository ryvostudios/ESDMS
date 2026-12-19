import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { asyncHandler } from "../http/async-handler.js";
import { statesForUser } from "./modules.service.js";

// Effective module states at the caller's own site, for navigation and route
// guards in the client. Enforcement itself is server-side (module-gate.js).
const router = Router();
router.use(authenticate);
router.get("/", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await statesForUser(req.user) });
}));
export default router;
