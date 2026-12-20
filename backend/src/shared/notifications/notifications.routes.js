import { ValidationError } from "../errors/app-error.js";
import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../authorization/require-permission.js";
import { requirePasswordChanged } from "../authorization/require-password-changed.js";
import { requireStepUp } from "../authorization/require-step-up.js";
import { asyncHandler } from "../http/async-handler.js";
import { validateUuidParam } from "../http/validate-uuid-param.js";
import * as admin from "./notification-admin.service.js";
import * as center from "./notification-center.service.js";
import * as prefs from "./preferences.service.js";
import * as push from "./push.service.js";
import * as templates from "./notification-templates.service.js";

const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req) });
});

// Every route acts only on the signed-in user's own notifications,
// preferences and devices; nothing accepts another user's id.
const router = Router();
router.use(authenticate);
router.param("id", validateUuidParam("id"));
router.get("/", asyncHandler(async (req, res) => {
  const { data, meta } = await center.list(req.user, req.query);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data, meta });
}));
router.get("/unread-count", reply(async (req) => ({ unread: await center.unreadCount(req.user) })));
router.post("/read-all", reply((req) => center.markAllRead(req.user, req.body)));
router.get("/preferences", reply((req) => prefs.getPreferences(req.user)));
router.put("/preferences", reply((req) => prefs.savePreferences(req.user, req.body)));
router.get("/push/config", reply(() => push.pushConfig()));
router.get("/push/devices", reply((req) => push.devices(req.user)));
router.post("/push/subscriptions", reply((req) => push.subscribe(req.user, req.body)));
router.post("/push/unsubscribe", reply((req) => push.revoke(req.user, { endpoint: typeof req.body?.endpoint === "string" ? req.body.endpoint.slice(0, 1000) : null })));
router.delete("/push/devices/:id", reply((req) => push.revoke(req.user, { id: req.params.id })));

const manage = requirePermission("notifications.manage");
router.get("/admin/templates/:type", requirePasswordChanged, manage, reply((req) => templates.templateEditor(req.user, req.params.type)));
router.post("/admin/templates/:type/preview", requirePasswordChanged, manage, reply((req) => templates.previewTemplate(req.user, req.params.type, req.body)));
router.put("/admin/templates/:type", requirePasswordChanged, manage, requireStepUp(), reply((req) => templates.saveTemplate(req.user, req.params.type, req.body)));
router.get("/admin/catalog", manage, reply(() => admin.eventCatalog()));
router.get("/admin/health", manage, reply(() => admin.health()));
router.get("/admin/failures", manage, reply(() => admin.failures()));
router.post("/admin/failures/:id/retry", manage, reply((req) => admin.retry(req.user, req.params.id)));
router.post("/admin/failures/:id/void", manage, reply((req) => {
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (reason.length < 5 || reason.length > 500) throw new ValidationError("Give a reason of 5–500 characters.");
  return admin.voidDelivery(req.user, req.params.id, reason);
}));
router.get("/admin/defaults", manage, reply(() => prefs.getDefaults()));
router.put("/admin/defaults", manage, reply((req) => prefs.saveDefaults(req.user, req.body)));
router.get("/admin/jobs", manage, reply(() => admin.jobRuns()));

router.post("/:id/read", reply((req) => center.markRead(req.user, req.params.id)));

export default router;
