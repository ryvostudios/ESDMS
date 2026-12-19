import crypto from "node:crypto";
import os from "node:os";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CHUNK, sha256File } from "./backup-crypto.js";

// Backup destinations (docs/v2/BACKUP.md §9). One interface, independent
// implementations. Generation, scheduling, encryption and the UI never
// depend on a provider:
//
//   check()                       → { ok, account?, freeBytes? }
//   putPackage(name, dir, parts)  → remote reference (folder)
//   verifyPackage(ref, parts)     → true when every part matches size + hash
//   listPackages()                → ESDMS-owned packages only
//   fetchPackage(ref, outDir)     → downloads every part
//   removePackage(ref)            → deletes one ESDMS-owned package
//
// Only names matching PACKAGE_NAME are ever listed or deleted, so retention
// can never touch unrelated files in the destination.

export const PACKAGE_NAME = /^esdms-(full|database|archive)-\d{8}T\d{6}Z-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const packageName = (kind, createdAt, backupId) =>
  `esdms-${{ FULL: "full", DATABASE_ONLY: "database", ARCHIVE: "archive" }[kind]}-${createdAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${backupId}`;

export class DestinationError extends Error {
  // kind: AUTH | QUOTA | THROTTLED | NOT_FOUND | NETWORK | PROVIDER | INVALID
  constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; }
}

function assertName(name) {
  if (!PACKAGE_NAME.test(name)) throw new DestinationError("INVALID", "Not an ESDMS backup package name.");
}
const PART_FILE = /^(package\.json|[a-z]+\.enc)$/;

// ---------------------------------------------------------------- local --
// A directory on the worker's machine (development, drills, or a mounted
// company volume). Writes go to a temporary name and are renamed into place.
export class LocalDestination {
  constructor({ root, folder }) {
    if (!root) throw new DestinationError("INVALID", "BACKUP_LOCAL_DESTINATION_ROOT isn't configured.");
    this.base = path.resolve(root);
    this.dir = path.resolve(this.base, folder);
    if (this.dir !== this.base && !this.dir.startsWith(`${this.base}${path.sep}`)) throw new DestinationError("INVALID", "The folder must stay inside the destination root.");
  }
  async check() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const probe = path.join(this.dir, `.esdms-probe-${crypto.randomUUID()}`);
    await fs.writeFile(probe, "ok", { mode: 0o600 });
    await fs.rm(probe);
    const st = await fs.statfs?.(this.dir).catch(() => null);
    return { ok: true, account: "Local folder", freeBytes: st ? st.bavail * st.bsize : null };
  }
  async putPackage(name, dir, parts) {
    assertName(name);
    const tmp = path.join(this.dir, `.incoming-${name}`);
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.mkdir(tmp, { recursive: true, mode: 0o700 });
    for (const p of parts) {
      if (!PART_FILE.test(p.file)) throw new DestinationError("INVALID", "Invalid part name.");
      await fs.copyFile(path.join(dir, p.file), path.join(tmp, p.file));
    }
    const final = path.join(this.dir, name);
    await fs.rename(tmp, final);
    return name;
  }
  async verifyPackage(ref, parts) {
    assertName(ref);
    for (const p of parts) {
      const file = path.join(this.dir, ref, p.file);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.size !== p.bytes || (await sha256File(file)) !== p.sha256) return false;
    }
    return true;
  }
  async listPackages() {
    const entries = await fs.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    return entries.filter((e) => e.isDirectory() && PACKAGE_NAME.test(e.name)).map((e) => ({ ref: e.name, name: e.name }));
  }
  async fetchPackage(ref, outDir) {
    assertName(ref);
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    for (const f of await fs.readdir(path.join(this.dir, ref))) if (PART_FILE.test(f)) await fs.copyFile(path.join(this.dir, ref, f), path.join(outDir, f));
  }
  async removePackage(ref) {
    assertName(ref);
    const target = path.join(this.dir, ref);
    const marker = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf8").catch(() => "{}"));
    if (marker.format !== "ESDMS-BACKUP") throw new DestinationError("INVALID", "Not an ESDMS backup package; nothing was deleted.");
    await fs.rm(target, { recursive: true });
  }
}

// ------------------------------------------------------------- http core --
// Backups use their own HTTP helper: longer timeouts than document storage,
// Retry-After-aware exponential backoff, error classification, and only
// allowlisted hosts (upload-session URLs are checked per provider).
export function makeHttp({ fetchImpl = fetch, allowHost, maxRetries = 4, timeoutMs = 120_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return async function http(url, options = {}, { expect = "json" } = {}) {
    const target = new URL(url);
    if (target.protocol !== "https:" || target.username || target.password || !allowHost(target.hostname)) throw new DestinationError("INVALID", "Refusing an unexpected provider address.");
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      // Google's resumable upload answers 308 for "chunk received, send more".
      const progress308 = options.redirect === "manual";
      try {
        response = await fetchImpl(url, { ...options, redirect: progress308 ? "manual" : "error", signal: controller.signal });
      } catch {
        clearTimeout(timer);
        if (attempt < maxRetries) { await sleep(Math.min(30_000, 500 * 2 ** attempt)); continue; }
        throw new DestinationError("NETWORK", "The backup destination couldn't be reached.");
      }
      if (expect !== "stream") clearTimeout(timer);
      if (response.ok || (progress308 && response.status === 308)) {
        if (expect === "stream") { response.clearTimeout = () => clearTimeout(timer); return response; }
        if (expect === "none") { await response.body?.cancel?.(); return response; }
        if (expect === "binary") return Buffer.from(await response.arrayBuffer());
        const text = await response.text();
        return text ? JSON.parse(text) : {};
      }
      clearTimeout(timer);
      await response.body?.cancel?.();
      const s = response.status;
      if ((s === 429 || s >= 500) && attempt < maxRetries) {
        const after = Number(response.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(60_000, after * 1000) : Math.min(30_000, 500 * 2 ** attempt));
        continue;
      }
      if (s === 401 || s === 403) throw new DestinationError("AUTH", "The destination refused the credentials. Reconnect the account.", s);
      if (s === 404 || s === 409) throw new DestinationError(s === 404 ? "NOT_FOUND" : "PROVIDER", s === 404 ? "Not found at the destination." : "The destination reported a conflict.", s);
      if (s === 507 || s === 413) throw new DestinationError("QUOTA", "The destination is out of space.", s);
      if (s === 429) throw new DestinationError("THROTTLED", "The destination is limiting requests. Try later.", s);
      throw new DestinationError("PROVIDER", "The destination reported an error.", s);
    }
  };
}

// Streams a download to disk while hashing it: memory stays flat whatever
// the part size.
export async function saveStream(response, file) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const source = Readable.fromWeb(response.body);
  source.on("data", (c) => { hash.update(c); bytes += c.length; });
  try { await pipeline(source, createWriteStream(file, { mode: 0o600 })); } finally { response.clearTimeout?.(); }
  return { bytes, sha256: hash.digest("hex") };
}

async function readChunk(fh, offset, size) {
  const buf = Buffer.alloc(size);
  const { bytesRead } = await fh.read(buf, 0, size, offset);
  return buf.subarray(0, bytesRead);
}

// ------------------------------------------------------------- Dropbox --
// App-folder access (existing connection). Upload sessions in 8 MiB chunks;
// verification compares Dropbox's content_hash with the one computed at
// packaging time.
export async function dropboxContentHash(file) {
  const fh = await fs.open(file, "r");
  const blocks = [];
  try {
    for (let pos = 0; ; pos += 4 * 1024 * 1024) {
      const chunk = await readChunk(fh, pos, 4 * 1024 * 1024);
      if (!chunk.length) break;
      blocks.push(crypto.createHash("sha256").update(chunk).digest());
    }
  } finally { await fh.close(); }
  return crypto.createHash("sha256").update(Buffer.concat(blocks)).digest("hex");
}

export class DropboxDestination {
  constructor({ token, folder, fetchImpl, sleep }) {
    this.token = token; this.folder = `/${folder.replace(/^\/+|\/+$/g, "")}`;
    this.http = makeHttp({ fetchImpl, sleep, allowHost: (h) => ["api.dropboxapi.com", "content.dropboxapi.com"].includes(h) });
  }
  rpc(method, body) { return this.http(`https://api.dropboxapi.com/2/${method}`, { method: "POST", headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
  content(method, args, body) { return this.http(`https://content.dropboxapi.com/2/${method}`, { method: "POST", headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/octet-stream", "Dropbox-API-Arg": JSON.stringify(args) }, body }); }
  async check() {
    const a = await this.rpc("users/get_current_account", null);
    const space = await this.rpc("users/get_space_usage", null).catch(() => null);
    const alloc = space?.allocation?.allocated;
    return { ok: true, account: a.email, freeBytes: Number.isFinite(alloc) ? alloc - space.used : null };
  }
  async putPackage(name, dir, parts) {
    assertName(name);
    for (const p of parts) {
      const file = path.join(dir, p.file);
      const size = (await fs.stat(file)).size;
      const commit = { path: `${this.folder}/${name}/${p.file}`, mode: "add", autorename: false, mute: true, strict_conflict: true };
      const fh = await fs.open(file, "r");
      try {
        const chunk = 8 * 1024 * 1024;
        if (size <= chunk) await this.content("files/upload", commit, await readChunk(fh, 0, size));
        else {
          const { session_id: sessionId } = await this.content("files/upload_session/start", { close: false }, await readChunk(fh, 0, chunk));
          let offset = chunk;
          while (size - offset > chunk) {
            await this.content("files/upload_session/append_v2", { cursor: { session_id: sessionId, offset }, close: false }, await readChunk(fh, offset, chunk));
            offset += chunk;
          }
          await this.content("files/upload_session/finish", { cursor: { session_id: sessionId, offset }, commit }, await readChunk(fh, offset, size - offset));
        }
      } finally { await fh.close(); }
    }
    return name;
  }
  async verifyPackage(ref, parts) {
    assertName(ref);
    for (const p of parts) {
      const meta = await this.rpc("files/get_metadata", { path: `${this.folder}/${ref}/${p.file}` }).catch(() => null);
      if (!meta || meta.size !== p.bytes || meta.content_hash !== p.dropboxHash) return false;
    }
    return true;
  }
  async listPackages() {
    const r = await this.rpc("files/list_folder", { path: this.folder, recursive: false }).catch((e) => { if (e.kind === "NOT_FOUND" || e.status === 409) return { entries: [] }; throw e; });
    return r.entries.filter((e) => e[".tag"] === "folder" && PACKAGE_NAME.test(e.name)).map((e) => ({ ref: e.name, name: e.name }));
  }
  async fetchPackage(ref, outDir) {
    assertName(ref);
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    const r = await this.rpc("files/list_folder", { path: `${this.folder}/${ref}` });
    for (const e of r.entries.filter((x) => PART_FILE.test(x.name))) {
      await saveStream(await this.http("https://content.dropboxapi.com/2/files/download", { method: "POST", headers: { Authorization: `Bearer ${this.token}`, "Dropbox-API-Arg": JSON.stringify({ path: e.path_lower }) } }, { expect: "stream" }), path.join(outDir, e.name));
    }
  }
  async removePackage(ref) {
    assertName(ref);
    await this.rpc("files/delete_v2", { path: `${this.folder}/${ref}` });
  }
}

// -------------------------------------------------------- Google Drive --
// drive.file scope (existing connection): ESDMS sees only files it created.
// Resumable uploads in 8 MiB chunks; verification by MD5.
export async function md5File(file) {
  const h = crypto.createHash("md5");
  const fh = await fs.open(file, "r");
  try { for (let pos = 0; ; pos += CHUNK) { const c = await readChunk(fh, pos, CHUNK); if (!c.length) break; h.update(c); } } finally { await fh.close(); }
  return h.digest("hex");
}

export class GoogleDriveDestination {
  constructor({ token, folder, fetchImpl, sleep }) {
    this.token = token; this.folder = folder.replace(/^\/+|\/+$/g, "");
    this.http = makeHttp({ fetchImpl, sleep, allowHost: (h) => h === "www.googleapis.com" });
  }
  api(resource, options = {}) { return this.http(`https://www.googleapis.com/drive/v3/${resource}`, { ...options, headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...options.headers } }); }
  async findChild(parent, name, folder) {
    const q = `name = '${name.replace(/['\\]/g, "")}' and trashed = false and '${parent}' in parents${folder ? " and mimeType = 'application/vnd.google-apps.folder'" : ""}`;
    const r = await this.api(`files?q=${encodeURIComponent(q)}&fields=files(id,name,size,md5Checksum,mimeType)&spaces=drive`);
    return r.files?.[0] ?? null;
  }
  async ensureFolder(parent, name) {
    const found = await this.findChild(parent, name, true);
    if (found) return found.id;
    return (await this.api("files?fields=id", { method: "POST", body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parent] }) })).id;
  }
  async root() {
    let parent = "root";
    for (const seg of this.folder.split("/").filter(Boolean)) parent = await this.ensureFolder(parent, seg);
    return parent;
  }
  async check() {
    const { user, storageQuota } = await this.api("about?fields=user(emailAddress),storageQuota(limit,usage)");
    await this.root();
    const limit = Number(storageQuota?.limit);
    return { ok: true, account: user?.emailAddress, freeBytes: Number.isFinite(limit) ? limit - Number(storageQuota.usage) : null };
  }
  async putPackage(name, dir, parts) {
    assertName(name);
    const parent = await this.ensureFolder(await this.root(), name);
    for (const p of parts) {
      const file = path.join(dir, p.file);
      const size = (await fs.stat(file)).size;
      const res = await this.http("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
        method: "POST", headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", "X-Upload-Content-Type": "application/octet-stream", "X-Upload-Content-Length": String(size) },
        body: JSON.stringify({ name: p.file, parents: [parent] }) }, { expect: "none" });
      const session = new URL(res.headers.get("location") ?? "about:blank");
      if (session.origin !== "https://www.googleapis.com" || session.pathname !== "/upload/drive/v3/files" || !session.searchParams.get("upload_id")) throw new DestinationError("PROVIDER", "Unexpected upload session.");
      const fh = await fs.open(file, "r");
      try {
        // 8 MiB is a multiple of Google's required 256 KiB chunk size.
        const chunk = 8 * 1024 * 1024;
        let offset = 0;
        do {
          const body = await readChunk(fh, offset, Math.min(chunk, size - offset));
          const headers = { Authorization: `Bearer ${this.token}`, "Content-Length": String(body.length) };
          if (size) headers["Content-Range"] = `bytes ${offset}-${offset + body.length - 1}/${size}`;
          const r = await this.http(session.toString(), { method: "PUT", redirect: "manual", headers, body }, { expect: "none" });
          offset += body.length;
          if (r.status !== 308) break;
        } while (offset < size);
      } finally { await fh.close(); }
    }
    return name;
  }
  async verifyPackage(ref, parts) {
    assertName(ref);
    const folder = await this.findChild(await this.root(), ref, true);
    if (!folder) return false;
    for (const p of parts) {
      const f = await this.findChild(folder.id, p.file, false);
      if (!f || Number(f.size) !== p.bytes || f.md5Checksum !== p.md5) return false;
    }
    return true;
  }
  async listPackages() {
    const root = await this.root();
    const q = `'${root}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`;
    const r = await this.api(`files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1000`);
    return (r.files ?? []).filter((f) => PACKAGE_NAME.test(f.name)).map((f) => ({ ref: f.name, name: f.name, id: f.id }));
  }
  async fetchPackage(ref, outDir) {
    assertName(ref);
    const folder = await this.findChild(await this.root(), ref, true);
    if (!folder) throw new DestinationError("NOT_FOUND", "Package not found.");
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    const r = await this.api(`files?q=${encodeURIComponent(`'${folder.id}' in parents and trashed = false`)}&fields=files(id,name)`);
    for (const f of (r.files ?? []).filter((x) => PART_FILE.test(x.name))) {
      await saveStream(await this.http(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media`, { headers: { Authorization: `Bearer ${this.token}` } }, { expect: "stream" }), path.join(outDir, f.name));
    }
  }
  async removePackage(ref) {
    assertName(ref);
    const folder = await this.findChild(await this.root(), ref, true);
    if (folder) await this.api(`files/${encodeURIComponent(folder.id)}`, { method: "DELETE" });
  }
}

// ------------------------------------------------------------ OneDrive --
// Microsoft Graph, Files.ReadWrite on the connected account's own OneDrive.
// Upload sessions in 10 MiB fragments (a multiple of 320 KiB, as Graph
// requires). Graph offers no SHA-256 for business drives (only QuickXorHash),
// so verification streams each part back to disk and compares SHA-256.
const FRAGMENT = 32 * 320 * 1024;
const MS_UPLOAD_HOST = (h) => h === "graph.microsoft.com" || h.endsWith(".sharepoint.com") || h === "api.onedrive.com" || h.endsWith(".microsoftpersonalcontent.com");

export class OneDriveDestination {
  constructor({ token, folder, fetchImpl, sleep }) {
    this.token = token; this.folder = folder.replace(/^\/+|\/+$/g, "");
    this.http = makeHttp({ fetchImpl, sleep, allowHost: MS_UPLOAD_HOST });
  }
  item(p) { return `https://graph.microsoft.com/v1.0/me/drive/root:/${[this.folder, ...p].filter(Boolean).map(encodeURIComponent).join("/")}`; }
  api(url, options = {}, opts) { return this.http(url, { ...options, headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...options.headers } }, opts); }
  async check() {
    const me = await this.api("https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail");
    const drive = await this.api("https://graph.microsoft.com/v1.0/me/drive?$select=quota");
    return { ok: true, account: me.mail || me.userPrincipalName, freeBytes: Number.isFinite(drive.quota?.remaining) ? drive.quota.remaining : null };
  }
  async putPackage(name, dir, parts) {
    assertName(name);
    for (const p of parts) {
      const file = path.join(dir, p.file);
      const size = (await fs.stat(file)).size;
      const { uploadUrl } = await this.api(`${this.item([name, p.file])}:/createUploadSession`, { method: "POST", body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "fail" } }) });
      const target = new URL(uploadUrl ?? "about:blank");
      if (target.protocol !== "https:" || !MS_UPLOAD_HOST(target.hostname)) throw new DestinationError("PROVIDER", "Unexpected upload session.");
      const fh = await fs.open(file, "r");
      try {
        for (let offset = 0; offset < size; offset += FRAGMENT) {
          const body = await readChunk(fh, offset, Math.min(FRAGMENT, size - offset));
          // The upload URL is pre-authorized; no Authorization header is sent to it.
          await this.http(uploadUrl, { method: "PUT", headers: { "Content-Length": String(body.length), "Content-Range": `bytes ${offset}-${offset + body.length - 1}/${size}` }, body }, { expect: "none" });
        }
      } finally { await fh.close(); }
    }
    return name;
  }
  async verifyPackage(ref, parts, workDir) {
    assertName(ref);
    for (const p of parts) {
      const meta = await this.api(`${this.item([ref, p.file])}`).catch(() => null);
      if (!meta || meta.size !== p.bytes) return false;
      const tmp = path.join(workDir ?? os.tmpdir(), `.verify-${crypto.randomUUID()}`);
      try {
        const got = await saveStream(await this.api(`${this.item([ref, p.file])}:/content`, {}, { expect: "stream" }), tmp);
        if (got.bytes !== p.bytes || got.sha256 !== p.sha256) return false;
      } finally { await fs.rm(tmp, { force: true }); }
    }
    return true;
  }
  async listPackages() {
    const r = await this.api(`${this.item([])}:/children?$select=name,folder&$top=999`).catch((e) => { if (e.kind === "NOT_FOUND") return { value: [] }; throw e; });
    return (r.value ?? []).filter((x) => x.folder && PACKAGE_NAME.test(x.name)).map((x) => ({ ref: x.name, name: x.name }));
  }
  async fetchPackage(ref, outDir) {
    assertName(ref);
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    const r = await this.api(`${this.item([ref])}:/children?$select=name`);
    for (const f of (r.value ?? []).filter((x) => PART_FILE.test(x.name))) {
      await saveStream(await this.api(`${this.item([ref, f.name])}:/content`, {}, { expect: "stream" }), path.join(outDir, f.name));
    }
  }
  async removePackage(ref) {
    assertName(ref);
    await this.http(this.item([ref]), { method: "DELETE", headers: { Authorization: `Bearer ${this.token}` } }, { expect: "none" });
  }
}

// Hashes recorded for each encrypted part when the package is made, so any
// later verification (worker or API) can compare without the local copy.
export async function partHashes(dir, parts) {
  const out = [];
  const all = [...parts.map((p) => p.file), "package.json"];
  for (const file of all) {
    const full = path.join(dir, file);
    out.push({ file, bytes: (await fs.stat(full)).size, sha256: await sha256File(full), md5: await md5File(full), dropboxHash: await dropboxContentHash(full) });
  }
  return out;
}
