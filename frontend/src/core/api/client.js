import { API_BASE_URL } from "../config/env.js";

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let onUnauthorized = () => {};

// AuthContext registers itself here once, on mount — this keeps the API
// client free of any dependency on React/auth state (no circular import),
// while still letting a 401 anywhere in the app trigger a clean logout.
// Auth itself rides on the HttpOnly session cookie (credentials: "include"
// below), never a token this client holds or attaches by hand.
export function configureApiClient({ onUnauthorized: onUnauthorizedFn }) {
  onUnauthorized = onUnauthorizedFn;
}

// Sensitive administration answers 403 STEP_UP_REQUIRED until the user
// re-verifies. A registered handler (StepUpProvider) asks for the password
// (+ code) and resolves true once POST /security/step-up succeeded; the
// original request is then retried exactly once.
let requestStepUp = null;
export function configureStepUp(handler) {
  requestStepUp = handler;
}

async function request(method, path, options = {}) {
  const { body, suppressUnauthorizedHandling, noStepUpRetry } = options;
  // A FormData body is always sent as multipart (never JSON-encoded to "{}").
  const isForm = options.isForm ?? body instanceof FormData;
  const headers = { ...options.headers };

  if (body && !isForm) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    credentials: "include",
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });

  const isJson = response.headers.get("content-type")?.includes("application/json");
  const payload = isJson ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    if (response.status === 401 && !suppressUnauthorizedHandling) {
      onUnauthorized();
    }

    if (response.status === 403 && payload?.error?.code === "STEP_UP_REQUIRED" && requestStepUp && !noStepUpRetry) {
      if (await requestStepUp(payload.error.details ?? {})) {
        return request(method, path, { ...options, noStepUpRetry: true });
      }
    }

    throw new ApiError(
      response.status,
      payload?.error?.code || "UNKNOWN_ERROR",
      payload?.error?.message || "Something went wrong. Please try again.",
      payload?.error?.details,
    );
  }

  return payload;
}

async function blobRequest(method, path, body, retried = false) {
  const isForm = body instanceof FormData;
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    credentials: "include",
    headers: body && !isForm ? { "Content-Type": "application/json" } : {},
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    if (response.status === 401) {
      onUnauthorized();
    }

    const isJson = response.headers.get("content-type")?.includes("application/json");
    const payload = isJson ? await response.json().catch(() => null) : null;
    if (response.status === 403 && payload?.error?.code === "STEP_UP_REQUIRED" && requestStepUp && !retried && await requestStepUp(payload.error.details ?? {})) {
      return blobRequest(method, path, body, true);
    }

    throw new ApiError(
      response.status,
      payload?.error?.code || "UNKNOWN_ERROR",
      payload?.error?.message || "Unable to download the file.",
    );
  }

  return response.blob();
}

export const apiClient = {
  get: (path, options) => request("GET", path, options),
  post: (path, body, options) => request("POST", path, { ...options, body }),
  patch: (path, body, options) => request("PATCH", path, { ...options, body }),
  put: (path, body, options) => request("PUT", path, { ...options, body }),
  del: (path, options) => request("DELETE", path, options),
  getBlob: (path) => blobRequest("GET", path),
  postBlob: (path, body) => blobRequest("POST", path, body),
};

// One key per user submission (Idempotency-Key): reuse it when retrying the
// same submission so the server returns what it already created (A-4).
export function newRequestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
