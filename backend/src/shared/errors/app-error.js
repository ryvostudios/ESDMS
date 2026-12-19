export class AppError extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message, details) {
    super(400, "VALIDATION_ERROR", message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required.") {
    super(401, "UNAUTHORIZED", message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to perform this action.") {
    super(403, "FORBIDDEN", message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found.") {
    super(404, "NOT_FOUND", message);
  }
}

export class ConflictError extends AppError {
  constructor(message, details) {
    super(409, "CONFLICT", message, details);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = "Service temporarily unavailable. Please try again.") {
    super(503, "SERVICE_UNAVAILABLE", message);
  }
}

// Module lifecycle refusals are expected outcomes, not server faults: they
// carry safe details and are not logged as errors (middleware/error-handler.js).
export class ModuleUnavailableError extends AppError {
  constructor(message, details) {
    super(503, "MODULE_UNAVAILABLE", message, details);
    this.expected = true;
  }
}

export class ModuleReadOnlyError extends AppError {
  constructor(message, details) {
    super(409, "MODULE_READ_ONLY", message, details);
  }
}

// Sensitive administration without a recent re-verification. The client
// prompts for password (+ code) and retries once.
export class StepUpRequiredError extends AppError {
  constructor(requireMfa = false) {
    super(403, "STEP_UP_REQUIRED", "Confirm your password to continue.", { requireMfa });
  }
}

export class MfaRequiredError extends AppError {
  constructor() {
    super(403, "MFA_REQUIRED", "This action requires two-step verification. Turn it on in Security settings first.");
  }
}

// Mandatory MFA policy: the account must enroll before protected actions.
export class MfaEnrollmentRequiredError extends AppError {
  constructor() {
    super(403, "MFA_ENROLLMENT_REQUIRED", "Your account must use two-step verification. Turn it on in Security settings to continue.");
  }
}
