import { asyncHandler } from "../../shared/http/async-handler.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import {
  listQuerySchema,
  searchItemsQuerySchema,
  createCatalogEntrySchema,
  updateCatalogEntrySchema,
  updateCompanyItemSchema,
} from "./material-catalog.validation.js";
import * as service from "./material-catalog.service.js";

function parseBody(schema, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError("Invalid request.", parsed.error.flatten());
  return parsed.data;
}

export const listUnitsOfMeasure = asyncHandler(async (req, res) => {
  const rows = await service.listUnitsOfMeasure();
  res.status(200).json({ success: true, data: rows });
});

export const list = asyncHandler(async (req, res) => {
  const query = parseBody(listQuerySchema, req.query);
  const { rows, total } = await service.listCatalog(req.user, query);
  res.status(200).json({ success: true, data: rows, meta: { page: query.page, pageSize: query.pageSize, total } });
});

export const searchItems = asyncHandler(async (req, res) => {
  const query = parseBody(searchItemsQuerySchema, req.query);
  const rows = await service.searchItems(req.user, query);
  res.status(200).json({ success: true, data: rows });
});

export const create = asyncHandler(async (req, res) => {
  const input = parseBody(createCatalogEntrySchema, req.body);
  const { entry, companyItem, possibleDuplicates } = await service.createCatalogEntry(req.user, input);
  res.status(201).json({
    success: true,
    data: { ...entry, companyItem },
    ...(possibleDuplicates.length > 0 && { meta: { possibleDuplicates } }),
  });
});

export const update = asyncHandler(async (req, res) => {
  const input = parseBody(updateCatalogEntrySchema, req.body);
  const updated = await service.updateCatalogEntry(req.user, req.params.id, input);
  res.status(200).json({ success: true, data: updated });
});

export const mergeCompanyItem = asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  const intoItemId = typeof body.intoItemId === "string" && /^[0-9a-f-]{36}$/i.test(body.intoItemId) ? body.intoItemId : null;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!intoItemId || reason.length < 5 || reason.length > 500) throw new ValidationError("Choose the item to keep and give a reason (5–500 characters).");
  res.status(200).json({ success: true, data: await service.mergeCompanyItem(req.user, req.params.companyItemId, { intoItemId, reason }) });
});

export const updateCompanyItem = asyncHandler(async (req, res) => {
  const input = parseBody(updateCompanyItemSchema, req.body);
  const updated = await service.updateCompanyItem(req.user, req.params.companyItemId, input);
  res.status(200).json({ success: true, data: updated });
});
