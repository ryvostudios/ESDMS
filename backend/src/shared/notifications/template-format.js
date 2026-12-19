import { z } from "zod";
import { CATEGORIES } from "./registry.js";

const DATE_EVENTS = new Set([
  "ATTENDANCE_CORRECTION_REQUESTED", "ATTENDANCE_CORRECTION_APPROVED",
  "ATTENDANCE_CORRECTION_REJECTED", "ATTENDANCE_AMENDED", "ATTENDANCE_FINALIZED",
  "ATTENDANCE_SUBMISSION_MISSING",
]);
const VARIABLE = /\{\{([a-z]+)\}\}/g;

export function templateVariables(event) {
  const variables = { event: "Default event title", category: "Notification category" };
  if (DATE_EVENTS.has(event.type)) variables.date = "Attendance date";
  return variables;
}

export function validTemplateText(event, text) {
  const allowed = templateVariables(event);
  const bare = text.replace(VARIABLE, (whole, name) => Object.hasOwn(allowed, name) ? "" : whole);
  return !/[{}<>\u0000-\u001f\u007f]/.test(bare);
}

export function templateInput(event) {
  const field = (max) => z.string().trim().min(1).max(max).refine(
    (value) => validTemplateText(event, value), "Use plain text and approved variables.",
  ).nullable();
  return z.strictObject({ title: field(160), summary: field(240) });
}

function render(text, fallback, values, limit) {
  if (!text) return fallback;
  let missing = false;
  const result = text.replace(VARIABLE, (_whole, name) => {
    const value = values[name];
    if (!value) missing = true;
    return value ?? "";
  });
  return missing ? fallback : result.slice(0, limit);
}

export function renderNotificationTemplate(event, row, presentation, template) {
  if (!event || (!template?.title && !template?.summary) || event.mandatory || presentation.restricted) return presentation;
  const values = {
    event: event.title,
    category: CATEGORIES[presentation.category] ?? "System",
  };
  if (DATE_EVENTS.has(event.type) && typeof row.payload?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.payload.date)) {
    values.date = row.payload.date;
  }
  const parsed = templateInput(event).safeParse(template);
  if (!parsed.success) return presentation;
  return {
    ...presentation,
    title: render(parsed.data.title, presentation.title, values, 160),
    summary: render(parsed.data.summary, presentation.summary, values, 160),
  };
}
