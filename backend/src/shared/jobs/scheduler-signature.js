import crypto from "node:crypto";

export function signRequest(body, token, { timestamp = String(Date.now()), nonce = crypto.randomBytes(16).toString("hex") } = {}) {
  return { timestamp, nonce, signature: crypto.createHmac("sha256", token).update(`${timestamp}.${nonce}.${body ?? ""}`).digest("hex") };
}
