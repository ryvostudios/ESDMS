import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { withTransaction } from "../db/with-transaction.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors/app-error.js";
import { notifyUsers } from "./notify.js";

// Company and technical announcements (docs/v2/NOTIFICATIONS.md §6). Plain
// text only (rendered as text, never HTML). COMPANY announcements need
// announcements.company.publish and stay within the publisher's site unless
// they have company-wide scope; TECHNICAL ones need
// announcements.technical.publish. The maintenance notice is separate.

const PERM = { COMPANY: "announcements.company.publish", TECHNICAL: "announcements.technical.publish" };
const companyWide = (actor) => actor.role === "CEO" || actor.permissions.has("workforce.all_sites");
const canPublish = (actor, category) => actor.permissions.has(PERM[category]);

// Editable fields, without defaults (an edit only touches what it names).
const fields = {
  title: z.string().trim().min(3).max(150),
  body: z.string().trim().min(1).max(4000),
  priority: z.enum(["NORMAL", "IMPORTANT"]),
  siteId: z.string().uuid().nullable(),
  departmentId: z.string().uuid().nullable(),
  roles: z.array(z.string().trim().min(2).max(30)).max(20),
  publishAt: z.string().datetime({ offset: true }).nullable(),
  expiresAt: z.string().datetime({ offset: true }).nullable(),
};
const baseSchema = z.object({
  ...fields, category: z.enum(["COMPANY", "TECHNICAL"]), priority: fields.priority.default("NORMAL"), siteId: fields.siteId.default(null),
  departmentId: fields.departmentId.default(null), roles: fields.roles.default([]), publishAt: fields.publishAt.default(null), expiresAt: fields.expiresAt.default(null),
}).strict();

function parse(schema, body) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid announcement.", z.flattenError(r.error));
  return r.data;
}

function assertScope(actor, input) {
  if (!canPublish(actor, input.category)) throw new ForbiddenError();
  if (input.category === "COMPANY" && !companyWide(actor)) {
    if (input.siteId && input.siteId !== actor.siteId) throw new ForbiddenError("Company announcements are limited to your site.");
    input.siteId = actor.siteId;
  }
  if (input.expiresAt && input.publishAt && input.expiresAt <= input.publishAt) throw new ValidationError("Expiry must be after publication.");
}

const view = (a) => ({ id: a.id, category: a.category, title: a.title, body: a.body, priority: a.priority, siteId: a.site_id, departmentId: a.department_id,
  roles: a.roles, status: a.status, publishAt: a.publish_at, expiresAt: a.expires_at, deliveredAt: a.delivered_at, revision: a.revision,
  createdAt: a.created_at, updatedAt: a.updated_at, live: a.status === "PUBLISHED" && a.publish_at && new Date(a.publish_at) <= new Date() && (!a.expires_at || new Date(a.expires_at) > new Date()) });

const audit = (client, actor, a, operation) => recordGovernanceAudit(client, { actorUserId: actor.id, action: "ANNOUNCEMENT_CHANGED",
  metadata: { siteId: a.site_id, announcementId: a.id, operation, category: a.category, title: a.title } });

// What the user may see now (dashboard and announcements page).
export async function current(user) {
  const { rows } = await pool.query(
    `SELECT * FROM announcements
      WHERE status = 'PUBLISHED' AND publish_at <= now() AND (expires_at IS NULL OR expires_at > now())
        AND (site_id IS NULL OR site_id = $1) AND (department_id IS NULL OR department_id = $2)
        AND (cardinality(roles) = 0 OR $3 = ANY(roles))
      ORDER BY priority = 'IMPORTANT' DESC, publish_at DESC LIMIT 50`, [user.siteId, user.departmentId ?? null, user.role]);
  return rows.map(view);
}

// Publishers' list: the categories they can publish, in their scope.
export async function manageList(actor) {
  const categories = Object.keys(PERM).filter((c) => canPublish(actor, c));
  if (!categories.length) throw new ForbiddenError();
  const { rows } = await pool.query(
    `SELECT * FROM announcements WHERE category = ANY($1) AND ($2::uuid IS NULL OR site_id IS NULL OR site_id = $2)
      ORDER BY created_at DESC LIMIT 200`, [categories, companyWide(actor) ? null : actor.siteId]);
  return rows.filter((a) => a.category === "TECHNICAL" || companyWide(actor) || a.site_id === actor.siteId).map(view);
}

export async function create(actor, body) {
  const input = parse(baseSchema, body);
  assertScope(actor, input);
  return withTransaction(async (client) => {
    const { rows: [a] } = await client.query(
      `INSERT INTO announcements (category, title, body, priority, site_id, department_id, roles, publish_at, expires_at, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [input.category, input.title, input.body, input.priority, input.siteId, input.departmentId, input.roles, input.publishAt, input.expiresAt, actor.id]);
    await audit(client, actor, a, "create");
    return view(a);
  });
}

async function lockOwned(client, actor, id) {
  const a = (await client.query("SELECT * FROM announcements WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!a || !canPublish(actor, a.category) || (a.category === "COMPANY" && !companyWide(actor) && a.site_id !== actor.siteId)) throw new NotFoundError("Announcement not found.");
  return a;
}

const updateSchema = z.object(fields).partial().extend({ revision: z.number().int().min(1) }).strict();

// Safe editing: drafts fully; published ones keep their audience (already
// notified) and can change text and expiry only. Archived ones are read-only.
export async function update(actor, id, body) {
  const input = parse(updateSchema, body);
  return withTransaction(async (client) => {
    const a = await lockOwned(client, actor, id);
    if (a.revision !== input.revision) throw new ConflictError("Someone else changed this announcement. Reload and try again.");
    if (a.status === "ARCHIVED") throw new ConflictError("Archived announcements can't be changed.");
    const audienceChange = ["siteId", "departmentId", "roles", "publishAt"].some((k) => k in input);
    if (a.status === "PUBLISHED" && audienceChange) throw new ConflictError("A published announcement's audience and publication time can't change. Archive it and publish a new one.");
    const pick = (k, current) => (k in input ? input[k] : current);
    const next = { category: a.category, siteId: pick("siteId", a.site_id), departmentId: pick("departmentId", a.department_id),
      publishAt: pick("publishAt", a.publish_at?.toISOString() ?? null), expiresAt: pick("expiresAt", a.expires_at?.toISOString() ?? null) };
    assertScope(actor, next);
    const { rows: [u] } = await client.query(
      `UPDATE announcements SET title = COALESCE($2, title), body = COALESCE($3, body), priority = COALESCE($4, priority), site_id = $5, department_id = $6,
              roles = COALESCE($7, roles), publish_at = $8, expires_at = $9, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
      [id, input.title ?? null, input.body ?? null, input.priority ?? null, next.siteId, next.departmentId, input.roles ?? null, next.publishAt, next.expiresAt]);
    await audit(client, actor, u, "update");
    return view(u);
  });
}

export async function publish(actor, id, body) {
  const input = parse(z.object({ revision: z.number().int().min(1) }).strict(), body);
  return withTransaction(async (client) => {
    const a = await lockOwned(client, actor, id);
    if (a.revision !== input.revision) throw new ConflictError("Someone else changed this announcement. Reload and try again.");
    if (a.status !== "DRAFT") throw new ConflictError("Only a draft can be published.");
    const { rows: [p] } = await client.query(
      `UPDATE announcements SET status = 'PUBLISHED', publish_at = COALESCE(publish_at, now()), published_by_user_id = $2, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 RETURNING *`, [id, actor.id]);
    if (new Date(p.publish_at) <= new Date()) await deliver(client, p);
    await audit(client, actor, p, "publish");
    return view((await client.query("SELECT * FROM announcements WHERE id = $1", [id])).rows[0]);
  });
}

export async function archive(actor, id) {
  return withTransaction(async (client) => {
    const a = await lockOwned(client, actor, id);
    if (a.status === "ARCHIVED") return view(a);
    const { rows: [u] } = await client.query("UPDATE announcements SET status = 'ARCHIVED', revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *", [id]);
    await audit(client, actor, u, "archive");
    return view(u);
  });
}

// In-app notice to the audience as it stands now (active users only; not
// the person who published it).
async function deliver(client, a) {
  const { rows } = await client.query(
    `SELECT u.id, u.site_id FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.is_active AND ($1::uuid IS NULL OR u.site_id = $1) AND ($2::uuid IS NULL OR u.department_id = $2)
        AND (cardinality($3::varchar[]) = 0 OR r.name = ANY($3)) LIMIT 5000`, [a.site_id, a.department_id, a.roles]);
  const bySite = Map.groupBy(rows.filter((r) => r.site_id && r.id !== a.published_by_user_id), (r) => r.site_id);
  for (const [siteId, users] of bySite) {
    await notifyUsers(client, users.map((u) => u.id), { eventType: "ANNOUNCEMENT_PUBLISHED", entityType: "ANNOUNCEMENT", entityId: a.id, siteId,
      payload: { title: a.title }, key: `ann:${a.id}` });
  }
  await client.query("UPDATE announcements SET delivered_at = CURRENT_TIMESTAMP WHERE id = $1", [a.id]);
  return rows.length;
}

// Scheduled publication (job runner).
export async function publishDueAnnouncements() {
  const { rows } = await pool.query("SELECT id FROM announcements WHERE status = 'PUBLISHED' AND delivered_at IS NULL AND publish_at <= now() AND (expires_at IS NULL OR expires_at > now()) LIMIT 50");
  let delivered = 0;
  for (const { id } of rows) {
    delivered += await withTransaction(async (client) => {
      const a = (await client.query("SELECT * FROM announcements WHERE id = $1 AND delivered_at IS NULL FOR UPDATE SKIP LOCKED", [id])).rows[0];
      return a ? deliver(client, a) : 0;
    });
  }
  return { announcements: rows.length, recipients: delivered };
}
