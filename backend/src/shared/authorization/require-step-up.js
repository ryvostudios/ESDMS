import { MfaRequiredError, StepUpRequiredError } from "../errors/app-error.js";
import { readStepUp, STEP_UP_COOKIE } from "../../modules/auth/security.service.js";

// Sensitive administration needs a recent re-verification (POST
// /auth/step-up), bound to this user and this session version. With
// requireMfa, the re-verification must have included a second factor.
export function requireStepUp({ requireMfa = false } = {}) {
  return function checkStepUp(req, res, next) {
    let claim = null;
    try {
      claim = readStepUp(req.cookies?.[STEP_UP_COOKIE] ?? "");
    } catch {
      claim = null;
    }
    if (!claim || claim.sub !== req.user?.id || claim.sv !== req.user?.sessionVersion) {
      return next(new StepUpRequiredError(requireMfa));
    }
    if (requireMfa && !claim.mfa) {
      return next(new MfaRequiredError());
    }
    return next();
  };
}
