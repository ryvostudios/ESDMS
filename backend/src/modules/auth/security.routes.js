import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { loginIpRateLimiter, securityUserRateLimiter } from "../../middleware/rate-limit.js";
import { requirePermission } from "../../shared/authorization/require-permission.js";
import { requirePasswordChanged } from "../../shared/authorization/require-password-changed.js";
import { requireStepUp } from "../../shared/authorization/require-step-up.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { validateUuidParam } from "../../shared/http/validate-uuid-param.js";
import config from "../../config/env.js";
import * as security from "./security.service.js";

const router = Router();
const reply = (fn) => asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await fn(req, res) });
});

// Public: the account owner completes a recovery from the link they were given.
router.post("/recovery/status", loginIpRateLimiter, reply((req) => security.recoveryStatus(security.parse(security.tokenSchema, req.body))));
router.post("/recovery/complete", loginIpRateLimiter, reply((req) => security.completeRecovery(security.parse(security.completeSchema, req.body))));

router.use(authenticate, requirePasswordChanged);
router.param("userId", validateUuidParam("userId"));

router.get("/mfa", reply((req) => security.mfaStatus(req.user)));
router.post("/mfa/enroll", requireStepUp(), securityUserRateLimiter, reply((req) => security.startEnrollment(req.user)));
router.post("/mfa/confirm", requireStepUp(), securityUserRateLimiter, reply((req) => security.confirmEnrollment(req.user, security.parse(security.codeSchema, req.body))));
router.post("/mfa/disable", securityUserRateLimiter, reply((req) => security.disableMfa(req.user, security.parse(security.disableSchema, req.body))));

router.post("/step-up", securityUserRateLimiter, reply(async (req, res) => {
  const { token, mfa, expiresInSeconds } = await security.stepUp(req.user, security.parse(security.stepUpSchema, req.body));
  res.cookie(security.STEP_UP_COOKIE, token, {
    httpOnly: true, secure: config.isProduction, sameSite: "strict", path: "/api", domain: config.cookieDomain, maxAge: expiresInSeconds * 1000,
  });
  return { mfa, expiresInSeconds };
}));

router.post("/mfa/:userId/reset", requirePermission("security.mfa.manage"), requireStepUp({ requireMfa: true }), securityUserRateLimiter,
  reply((req) => security.resetMfa(req.user, req.params.userId, security.parse(security.reasonSchema, req.body))));
router.post("/recovery", requirePermission("security.recovery.initiate"), requireStepUp({ requireMfa: true }), securityUserRateLimiter,
  reply((req) => security.initiateRecovery(req.user, security.parse(security.recoverySchema, req.body))));

export default router;
