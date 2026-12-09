import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../authorization/require-permission.js";
import { requirePasswordChanged } from "../authorization/require-password-changed.js";
import { asyncHandler } from "../http/async-handler.js";
import { attentionFor } from "./attention.js";
import { dashboardFor, getSettings, savePreferences, saveSettings } from "./dashboard.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});

// Platform component (System Administration manifest). Every widget's data
// comes from its own module's authorized API; this only composes.
const router = Router();
router.use(authenticate, requirePasswordChanged);
router.get("/", reply((req) => dashboardFor(req.user)));
router.get("/attention", reply((req) => attentionFor(req.user)));
router.put("/preferences", reply((req) => savePreferences(req.user, req.body)));
router.get("/settings", requirePermission("dashboard.configure"), reply(() => getSettings()));
router.put("/settings", requirePermission("dashboard.configure"), reply((req) => saveSettings(req.user, req.body)));
export default router;
