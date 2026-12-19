import crypto from "node:crypto";
import fs from "node:fs/promises";

// ESDMS-BACKUP v1 (docs/v2/BACKUP.md §5). Established primitives only
// (Node crypto / OpenSSL): X25519 + HKDF-SHA256 to wrap a random per-backup
// data key for each recipient public key, and chunked AES-256-GCM for the
// parts. The worker needs only public keys; decryption needs a custodian's
// offline private key.

export const FORMAT = "ESDMS-BACKUP";
export const VERSION = 1;
export const CHUNK = 4 * 1024 * 1024;
const PART_MAGIC = Buffer.from("EBP1");
const PUB = "esdms-backup-pub-1:";
const PRIV = "esdms-backup-key-1:";

export class BackupCryptoError extends Error {}

export function generateRecoveryKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const pub = `${PUB}${publicKey.export({ format: "der", type: "spki" }).toString("base64")}`;
  return { publicKey: pub, privateKey: `${PRIV}${privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")}`, keyId: keyIdOf(pub) };
}

function parsePublic(text) {
  if (typeof text !== "string" || !text.startsWith(PUB)) throw new BackupCryptoError("Not an ESDMS backup public key.");
  return crypto.createPublicKey({ key: Buffer.from(text.slice(PUB.length), "base64"), format: "der", type: "spki" });
}
function parsePrivate(text) {
  if (typeof text !== "string" || !text.trim().startsWith(PRIV)) throw new BackupCryptoError("Not an ESDMS backup recovery key.");
  return crypto.createPrivateKey({ key: Buffer.from(text.trim().slice(PRIV.length), "base64"), format: "der", type: "pkcs8" });
}
const spki = (key) => key.export({ format: "der", type: "spki" });
export const keyIdOf = (publicText) => crypto.createHash("sha256").update(spki(parsePublic(publicText))).digest("hex").slice(0, 16);

function kek(shared, ephemeralDer, recipientDer) {
  return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([ephemeralDer, recipientDer]), Buffer.from("esdms-backup-v1 key wrap"), 32));
}

// One wrapped copy of the data key per recipient public key.
export function wrapDataKey(dataKey, recipients, backupId) {
  if (!recipients.length) throw new BackupCryptoError("No recovery public key is configured.");
  return recipients.map((text) => {
    const recipient = parsePublic(text);
    const eph = crypto.generateKeyPairSync("x25519");
    const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: recipient });
    const id = keyIdOf(text);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", kek(shared, spki(eph.publicKey), spki(recipient)), iv);
    cipher.setAAD(Buffer.from(`${FORMAT}|${VERSION}|${backupId}|${id}`));
    const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    return { keyId: id, ephemeral: spki(eph.publicKey).toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), wrapped: wrapped.toString("base64") };
  });
}

export function unwrapDataKey(entries, privateText, backupId) {
  const priv = parsePrivate(privateText);
  const pubDer = spki(crypto.createPublicKey(priv));
  const id = crypto.createHash("sha256").update(pubDer).digest("hex").slice(0, 16);
  const entry = entries.find((e) => e.keyId === id);
  if (!entry) throw new BackupCryptoError("This recovery key isn't one of the backup's recipients.");
  try {
    const ephDer = Buffer.from(entry.ephemeral, "base64");
    const shared = crypto.diffieHellman({ privateKey: priv, publicKey: crypto.createPublicKey({ key: ephDer, format: "der", type: "spki" }) });
    const decipher = crypto.createDecipheriv("aes-256-gcm", kek(shared, ephDer, pubDer), Buffer.from(entry.iv, "base64"));
    decipher.setAAD(Buffer.from(`${FORMAT}|${VERSION}|${backupId}|${id}`));
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(entry.wrapped, "base64")), decipher.final()]);
  } catch {
    throw new BackupCryptoError("The recovery key could not unlock this backup.");
  }
}

const aad = (backupId, part, index, final) => Buffer.from(`${FORMAT}|${VERSION}|${backupId}|${part}|${index}|${final ? 1 : 0}`);
const nonce = (prefix, index) => { const n = Buffer.alloc(12); prefix.copy(n, 0); n.writeUInt32BE(index, 8); return n; };

// Encrypts a file to `out`, chunk by chunk. Returns plaintext and
// ciphertext SHA-256 and sizes. Memory stays at one chunk.
export async function encryptFile(inPath, outPath, { dataKey, backupId, part }) {
  const input = await fs.open(inPath, "r");
  const output = await fs.open(outPath, "wx", 0o600);
  const plainHash = crypto.createHash("sha256");
  const cipherHash = crypto.createHash("sha256");
  let plainBytes = 0; let cipherBytes = 0;
  const write = async (buf) => { await output.write(buf); cipherHash.update(buf); cipherBytes += buf.length; };
  try {
    const prefix = crypto.randomBytes(8);
    await write(Buffer.concat([PART_MAGIC, prefix]));
    const size = (await input.stat()).size;
    const chunks = Math.max(1, Math.ceil(size / CHUNK));
    if (chunks > 0xffffffff) throw new BackupCryptoError("Part too large.");
    const buf = Buffer.alloc(CHUNK);
    for (let index = 0; index < chunks; index += 1) {
      const { bytesRead } = await input.read(buf, 0, CHUNK, index * CHUNK);
      const plain = buf.subarray(0, bytesRead);
      plainHash.update(plain); plainBytes += bytesRead;
      const cipher = crypto.createCipheriv("aes-256-gcm", dataKey, nonce(prefix, index));
      cipher.setAAD(aad(backupId, part, index, index === chunks - 1));
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      const len = Buffer.alloc(4); len.writeUInt32BE(body.length, 0);
      await write(Buffer.concat([len, body, cipher.getAuthTag()]));
    }
    if (plainBytes !== size) throw new BackupCryptoError("The file changed while it was being encrypted.");
  } finally {
    await input.close(); await output.close();
  }
  return { plainSha256: plainHash.digest("hex"), plainBytes, cipherSha256: cipherHash.digest("hex"), cipherBytes };
}

// Decrypts and authenticates every chunk; a truncated, reordered, swapped or
// altered part, or a wrong key, throws before the output is trusted.
export async function decryptFile(inPath, outPath, { dataKey, backupId, part }) {
  const input = await fs.open(inPath, "r");
  const output = await fs.open(outPath, "wx", 0o600);
  const plainHash = crypto.createHash("sha256");
  let plainBytes = 0;
  try {
    const size = (await input.stat()).size;
    const head = Buffer.alloc(12);
    await input.read(head, 0, 12, 0);
    if (!head.subarray(0, 4).equals(PART_MAGIC)) throw new BackupCryptoError("Not an ESDMS backup part.");
    const prefix = head.subarray(4, 12);
    let pos = 12; let index = 0; let sawFinal = false;
    while (pos < size) {
      if (sawFinal) throw new BackupCryptoError("Unexpected data after the final chunk.");
      const lenBuf = Buffer.alloc(4);
      await input.read(lenBuf, 0, 4, pos);
      const len = lenBuf.readUInt32BE(0);
      if (len > CHUNK + 16 || pos + 4 + len + 16 > size) throw new BackupCryptoError("The backup part is truncated or damaged.");
      const body = Buffer.alloc(len); const tag = Buffer.alloc(16);
      await input.read(body, 0, len, pos + 4);
      await input.read(tag, 0, 16, pos + 4 + len);
      pos += 4 + len + 16;
      const final = pos >= size;
      const decipher = crypto.createDecipheriv("aes-256-gcm", dataKey, nonce(prefix, index));
      decipher.setAAD(aad(backupId, part, index, final));
      decipher.setAuthTag(tag);
      let plain;
      try { plain = Buffer.concat([decipher.update(body), decipher.final()]); } catch { throw new BackupCryptoError("The backup part failed authentication (wrong key, damaged or tampered)."); }
      await output.write(plain); plainHash.update(plain); plainBytes += plain.length;
      sawFinal = final; index += 1;
    }
    if (!sawFinal) throw new BackupCryptoError("The backup part is truncated.");
  } catch (error) {
    await output.close().catch(() => {}); await fs.rm(outPath, { force: true });
    await input.close();
    throw error instanceof BackupCryptoError ? error : new BackupCryptoError("The backup part could not be read.");
  }
  await input.close(); await output.close();
  return { plainSha256: plainHash.digest("hex"), plainBytes };
}

export async function sha256File(path) {
  const h = crypto.createHash("sha256");
  const fh = await fs.open(path, "r");
  try {
    const buf = Buffer.alloc(CHUNK);
    for (let pos = 0; ; ) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead)); pos += bytesRead;
    }
  } finally { await fh.close(); }
  return h.digest("hex");
}
