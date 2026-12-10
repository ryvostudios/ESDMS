import { z } from "zod";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { MODULES } from "../../shared/modules/module-registry.js";
import { parse } from "./cms.service.js";
import { readSettingHistory, readStructuredSetting, writeStructuredSetting } from "./structured-settings.repository.js";

const KEY = "navigation.primary";
const paths = new Set(["/actions", "/announcements"]);
for (const module of MODULES) {
  if (module.status !== "implemented" || module.core || module.id === "backup") continue;
  for (const item of module.navigation) paths.add(item.path);
}

const label = z.string().trim().min(1).max(48).regex(/^[\p{L}\p{M}\p{N} &'().,–-]+$/u);
const entries = z.array(z.strictObject({
  path: z.string().refine((value) => paths.has(value), "Choose a supported navigation destination."),
  label: label.optional(),
  group: label.optional(),
  hidden: z.boolean().optional(),
})).max(paths.size).refine(
  (items) => new Set(items.map((item) => item.path)).size === items.length,
  "A destination can appear only once.",
);
const input = z.strictObject({ revision: z.number().int().positive(), entries });

function readEntries(value) {
  try {
    const result = entries.safeParse(JSON.parse(value));
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

export async function getNavigation() {
  const { revision, value } = await readStructuredSetting(KEY, readEntries);
  return { revision, entries: value };
}

export async function getNavigationEditor() {
  const [settings, history] = await Promise.all([
    getNavigation(),
    readSettingHistory(KEY),
  ]);
  return { ...settings, paths: [...paths], history };
}

export async function saveNavigation(actor, body) {
  if (!actor.permissions.has("cms.content.manage")) throw new ForbiddenError();
  const next = parse(input, body);
  const { revision, value } = await writeStructuredSetting(actor, KEY, { revision: next.revision, value: next.entries }, readEntries);
  return { revision, entries: value };
}
