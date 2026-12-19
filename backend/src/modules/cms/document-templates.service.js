import { z } from "zod";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { decodeDocumentTemplates, DOCUMENT_TEMPLATES, documentTemplate, documentType, EMPTY_TEMPLATE } from "../../shared/documents/templates.js";
import { parse } from "./cms.service.js";
import { readSettingHistory, readStructuredSetting, writeStructuredSetting } from "./structured-settings.repository.js";

const KEY = "document.templates";

export async function templateSettings() {
  const [settings, history] = await Promise.all([
    readStructuredSetting(KEY, decodeDocumentTemplates), readSettingHistory(KEY),
  ]);
  return { ...settings, types: DOCUMENT_TEMPLATES, defaultTemplate: EMPTY_TEMPLATE, history };
}

export async function saveDocumentTemplate(actor, type, body) {
  if (!actor.permissions.has("cms.branding.manage")) throw new ForbiddenError();
  const key = parse(documentType, type);
  const input = parse(z.strictObject({ revision: z.number().int().positive(), template: documentTemplate(key).nullable() }), body);
  const { value } = await readStructuredSetting(KEY, decodeDocumentTemplates);
  if (input.template) value[key] = input.template;
  else delete value[key];
  return writeStructuredSetting(actor, KEY, { revision: input.revision, value }, decodeDocumentTemplates);
}
