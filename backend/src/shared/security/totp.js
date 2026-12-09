import crypto from "node:crypto";

// RFC 4226 / RFC 6238 TOTP (SHA-1, 6 digits, 30 s), standard library only.
// Authenticator apps (Google/Microsoft Authenticator, 1Password, …) all
// implement exactly these defaults.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of text.replace(/[\s=]/g, "").toUpperCase()) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base32.");
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(secret, counter, digits = 6) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = crypto.createHmac("sha1", secret).update(message).digest();
  const offset = hash[hash.length - 1] & 15;
  const binary = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function stepAt(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

// The matching time step within ±window, or null. Callers must reject a
// step <= the last accepted one (replay protection lives with the stored
// enrollment, see security.service.js).
export function verifyTotp(secret, code, { nowMs = Date.now(), window = 1 } = {}) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = stepAt(nowMs);
  for (let delta = -window; delta <= window; delta += 1) {
    if (crypto.timingSafeEqual(Buffer.from(hotp(secret, step + delta)), Buffer.from(code))) return step + delta;
  }
  return null;
}
