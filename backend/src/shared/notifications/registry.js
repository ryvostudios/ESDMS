import { events as attendance } from "../../modules/attendance/attendance.notifications.js";
import { events as security } from "../../modules/auth/auth.notifications.js";
import { events as gatePass } from "../../modules/gate-pass/gate-pass.notifications.js";
import { events as leave } from "../../modules/leave/leave.notifications.js";
import { events as procurement } from "../../modules/material-demand/material-demand.notifications.js";
import { events as receiving } from "../../modules/receiving/receiving.notifications.js";
import { events as rotation } from "../../modules/rotation/rotation.notifications.js";
import { events as workforce } from "../../modules/workforce/workforce.notifications.js";
import { events as backup } from "../../modules/backup/backup.notifications.js";

// Trusted, code-defined notification event registry (docs/v2/NOTIFICATIONS.md
// §2). Modules declare their events in <module>.notifications.js; a new
// module adds one import line. No templates are executed: titles are fixed
// strings and summaries are small functions over whitelisted payload fields.

export const CATEGORIES = Object.freeze({
  WORKFORCE: "Workforce", ATTENDANCE: "Attendance", LEAVE: "Leave", ROTATION: "Rotation", GATE_PASS: "Gate Pass",
  PROCUREMENT: "Procurement", RECEIVING: "Material Receiving", ADMINISTRATION: "Administration", SECURITY: "Security",
  ANNOUNCEMENTS: "Announcements", SYSTEM: "System Health",
});
// Reserved for later phases; no events are registered for them yet.
export const PLANNED_CATEGORIES = Object.freeze({ BACKUP: "Backup and Recovery (Phase 8)", HELP_DESK: "IT Help Desk (planned)", COMPANY_MAIL: "Company Mail (Phase 10)" });

const core = [
  { type: "ANNOUNCEMENT_PUBLISHED", module: "notifications", category: "ANNOUNCEMENTS", title: "New announcement",
    describe: (p) => p.title ?? null, link: () => "/announcements", priority: "NORMAL" },
];

const DEFAULTS = { priority: "NORMAL", mandatory: false, channels: ["IN_APP", "PUSH"], retention: "STANDARD" };
export const EVENTS = new Map([...core, ...security, ...attendance, ...leave, ...rotation, ...workforce, ...gatePass, ...procurement, ...receiving, ...backup]
  .map((e) => [e.type, Object.freeze({ ...DEFAULTS, ...e })]));

export const definitionOf = (type) => EVENTS.get(type) ?? null;
export const categoryOf = (def, row) => (typeof def?.category === "function" ? def.category(row) : def?.category ?? "SYSTEM");

// In-app paths only: "/x/y" — never "//host", a scheme, or backslashes.
const SAFE_PATH = /^\/(?!\/)[A-Za-z0-9/_\-?=&.%]*$/;

// What a user may see for a stored notification: registry text, never the
// raw payload.
// `viewer` (optional): a notice whose event declares `access` is shown in
// full only while the reader still holds one of those permissions. Someone
// who lost access keeps the history entry, but only its generic title.
export function present(row, viewer = null) {
  const def = definitionOf(row.event_type);
  let summary = null;
  let link = null;
  const restricted = Boolean(viewer && def?.access && !def.access.some((code) => viewer.permissions.has(code)));
  if (!restricted) {
    try { summary = def?.describe ? def.describe(row.payload ?? {}) : null; } catch { summary = null; }
    try { link = def?.link ? def.link(row) : null; } catch { link = null; }
  }
  return {
    title: def?.title ?? "Notification",
    summary: typeof summary === "string" ? summary.slice(0, 160) : null,
    category: categoryOf(def, row),
    module: def?.module ?? null,
    priority: def?.priority ?? "NORMAL",
    mandatory: Boolean(def?.mandatory),
    link: typeof link === "string" && SAFE_PATH.test(link) ? link : null,
    restricted,
  };
}

// Lock-screen push text: the generic title only.
export const pushText = (row) => ({ title: "E-Set DMS", body: definitionOf(row.event_type)?.title ?? "You have a new notification", url: present(row).link ?? "/notifications" });

export function catalog() {
  return [...EVENTS.values()].map((e) => ({ type: e.type, module: e.module, category: typeof e.category === "function" ? "LEAVE/ROTATION" : e.category,
    title: e.title, priority: e.priority, mandatory: e.mandatory, channels: e.channels, retention: e.retention }));
}
