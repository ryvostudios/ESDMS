import { z } from "zod";
import pool from "../../config/database.js";
import { NotFoundError, ValidationError } from "../errors/app-error.js";
import { effectiveStates } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";
import { CATEGORIES, EVENTS, definitionOf, present } from "./registry.js";
import { renderNotificationTemplate } from "./template-format.js";

// Notification center (docs/v2/NOTIFICATIONS.md §3). A user sees only rows
// addressed to them, or to their CURRENT role at their CURRENT site — never
// by id alone. Responses carry registry text, never raw payloads. Reading is
// per-user state and never touches a business record.

const VISIBLE = `n.channel = 'IN_APP' AND (n.recipient_user_id = $1 OR (n.recipient_role IS NOT NULL AND n.recipient_role = $2 AND n.recipient_site_id = $3))`;
const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE"]);

const listSchema = z.object({
  unread: z.enum(["true", "false"]).optional(),
  category: z.enum(Object.keys(CATEGORIES)).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  search: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
}); // unknown keys (e.g. a spoofed siteId) are dropped, never honoured

// Event types matching a category or a search word (titles are registry
// text, so search runs over them rather than over stored payloads).
function eventTypesFor({ category, search }) {
  if (!category && !search) return null;
  const term = search?.toLowerCase();
  return [...EVENTS.values()].filter((e) => {
    const dynamic = typeof e.category === "function";
    const inCategory = !category || (dynamic ? ["LEAVE", "ROTATION"].includes(category) : e.category === category);
    const label = dynamic ? "leave rotation" : (CATEGORIES[e.category] ?? "").toLowerCase();
    return inCategory && (!term || e.title.toLowerCase().includes(term) || label.includes(term));
  }).map((e) => e.type);
}

export async function list(user, query) {
  const r = listSchema.safeParse(query ?? {});
  if (!r.success) throw new ValidationError("Invalid notification filters.", z.flattenError(r.error));
  const f = r.data;
  const types = eventTypesFor(f);
  const params = [user.id, user.role, user.siteId, f.unread === "true", types, f.from ?? null, f.to ?? null];
  const where = `${VISIBLE} AND (NOT $4 OR NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = $1 AND r.outbox_id = n.id))
    AND ($5::text[] IS NULL OR n.event_type = ANY($5)) AND ($6::date IS NULL OR n.created_at >= $6::date) AND ($7::date IS NULL OR n.created_at < $7::date + 1)`;
  const [{ rows }, { rows: [{ total }] }, unread, states] = await Promise.all([
    pool.query(
      `SELECT page.*, template.title AS template_title, template.summary AS template_summary
         FROM (
           SELECT n.id, n.event_type, n.entity_type, n.entity_id, n.recipient_role, n.payload, n.created_at,
                  EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = $1 AND r.outbox_id = n.id) AS read
             FROM notification_outbox n WHERE ${where} ORDER BY n.created_at DESC, n.id LIMIT $8 OFFSET $9
         ) page LEFT JOIN LATERAL (
           SELECT title, summary FROM notification_template_versions
            WHERE event_type = page.event_type AND created_at <= page.created_at
            ORDER BY created_at DESC, revision DESC LIMIT 1
         ) template ON true ORDER BY page.created_at DESC, page.id`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize]),
    pool.query(`SELECT count(*)::int AS total FROM notification_outbox n WHERE ${where}`, params),
    unreadCount(user),
    restrictedStateRows(),
  ]);
  // Category filtering for events whose category depends on the row.
  // ponytail: post-page filter, so for ENTITLEMENT_* rows a page can be short
  // and total can overcount; move the entity_type test into SQL if it matters.
  const moduleState = effectiveStates(states, user.siteId);
  const data = rows.map((row) => {
    const p = renderNotificationTemplate(definitionOf(row.event_type), row, present(row, user),
      { title: row.template_title, summary: row.template_summary });
    const available = !p.module || !UNAVAILABLE.has(moduleState[p.module]);
    return { id: row.id, eventType: row.event_type, entityType: row.entity_type, entityId: row.entity_id, createdAt: row.created_at, read: row.read,
      title: p.title, summary: p.summary, category: p.category, categoryLabel: CATEGORIES[p.category] ?? "System", priority: p.priority,
      link: available ? p.link : null, available, restricted: p.restricted };
  }).filter((x) => !f.category || x.category === f.category);
  return { data, meta: { page: f.page, pageSize: f.pageSize, total, unread, categories: CATEGORIES } };
}

export async function unreadCount(user) {
  const { rows: [{ n }] } = await pool.query(
    `SELECT count(*)::int AS n FROM notification_outbox n
      WHERE ${VISIBLE} AND n.created_at > now() - interval '180 days'
        AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = $1 AND r.outbox_id = n.id)`,
    [user.id, user.role, user.siteId]);
  return n;
}

export async function markRead(user, id) {
  const { rowCount } = await pool.query(
    `INSERT INTO notification_reads (user_id, outbox_id)
     SELECT $1, n.id FROM notification_outbox n WHERE n.id = $4 AND ${VISIBLE}
     ON CONFLICT DO NOTHING`, [user.id, user.role, user.siteId, id]);
  if (!rowCount) {
    const { rowCount: visible } = await pool.query(`SELECT 1 FROM notification_outbox n WHERE n.id = $4 AND ${VISIBLE}`, [user.id, user.role, user.siteId, id]);
    if (!visible) throw new NotFoundError("Notification not found.");
  }
  return { read: true, unread: await unreadCount(user) };
}

export async function markAllRead(user, body = {}) {
  const types = body?.category && CATEGORIES[body.category] ? eventTypesFor({ category: body.category }) : null;
  const { rowCount } = await pool.query(
    `INSERT INTO notification_reads (user_id, outbox_id)
     SELECT $1, n.id FROM notification_outbox n
      WHERE ${VISIBLE} AND ($4::text[] IS NULL OR n.event_type = ANY($4))
        AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = $1 AND r.outbox_id = n.id)
     ON CONFLICT DO NOTHING`, [user.id, user.role, user.siteId, types]);
  return { marked: rowCount, unread: await unreadCount(user) };
}
