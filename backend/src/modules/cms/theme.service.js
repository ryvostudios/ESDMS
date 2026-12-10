import { z } from "zod";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { parse } from "./cms.service.js";
import { readSettingHistory, readStructuredSetting, writeStructuredSetting } from "./structured-settings.repository.js";

const KEY = "theme.palette";
const LIGHT_SURFACES = ["#ffffff", "#e4f6fc", "#f0f9ff"];
const PAGE_COLORS = ["#eef2f5", "#f5f7fa", "#f5f2ec"];
const DEFAULTS = { primary: "#0673a0", secondary: "#202a32", accent: "#00bfef", background: PAGE_COLORS[0] };
const HEX = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a six-digit hexadecimal color.").toLowerCase();

function luminance(color) {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(color, surface) {
  const [lighter, darker] = [luminance(color), luminance(surface)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const palette = z.strictObject({ primary: HEX, secondary: HEX, accent: HEX, background: z.enum(PAGE_COLORS) })
  .superRefine(({ primary, secondary, accent, background }, context) => {
    const reject = (path, message) => context.addIssue({ code: "custom", path: [path], message });
    if ([...LIGHT_SURFACES, background].some((surface) => contrast(primary, surface) < 4.5)) {
      reject("primary", "Primary color needs at least 4.5:1 contrast against light surfaces.");
    }
    if (contrast("#a7afb6", secondary) < 4.5 || contrast("#008eb2", secondary) < 3) {
      reject("secondary", "Choose a darker navigation color to keep labels and keyboard focus visible.");
    }
    if (luminance(accent) <= luminance(secondary) || contrast(accent, secondary) < 3) {
      reject("accent", "Accent color needs at least 3:1 contrast against dark navigation.");
    }
  });
const update = z.strictObject({ revision: z.number().int().positive(), value: palette.nullable() });

function decode(value) {
  try {
    return palette.nullable().safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

export function getPalette() {
  return readStructuredSetting(KEY, decode);
}

export async function getThemeEditor() {
  const [settings, history] = await Promise.all([getPalette(), readSettingHistory(KEY)]);
  return { ...settings, defaults: DEFAULTS, pageColors: PAGE_COLORS, history };
}

export function savePalette(actor, body) {
  if (!actor.permissions.has("cms.branding.manage")) throw new ForbiddenError();
  return writeStructuredSetting(actor, KEY, parse(update, body), decode);
}
