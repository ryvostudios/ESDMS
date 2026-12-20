import { mutateConfiguration } from "../../shared/audit/configuration-audit.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { ValidationError, ConflictError, NotFoundError } from "../../shared/errors/app-error.js";
import { resolveCreateSiteId, resolveTargetSiteId, employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { createDepartmentSchema, updateDepartmentSchema, departmentListQuerySchema } from "./departments.validation.js";
import {
  listActiveDepartmentsForSite,
  listDepartmentsForSite,
  findDepartmentById,
  nameExistsForSite,
  insertDepartment,
  updateDepartmentFields,
  hasActiveAssignments,
} from "./departments.repository.js";

function parseBody(schema, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError("Invalid request.", parsed.error.flatten());
  return parsed.data;
}

export const list = asyncHandler(async (req, res) => {
  const query = parseBody(departmentListQuerySchema, req.query);
  const siteId = resolveTargetSiteId(req.user, query.siteId);
  const rows = await listActiveDepartmentsForSite(siteId);
  res.status(200).json({ success: true, data: rows });
});

// Workforce configuration view: all departments (active + archived) for the
// actor's site, or every site for a company-wide scope.
export const listAll = asyncHandler(async (req, res) => {
  const scope = employeeSiteFilter(req.user);
  const rows = await listDepartmentsForSite(scope);
  res.status(200).json({ success: true, data: rows });
});

export const create = asyncHandler(async (req, res) => {
  const input = parseBody(createDepartmentSchema, req.body);
  const siteId = resolveCreateSiteId(req.user, input.siteId, "departments");

  if (await nameExistsForSite(siteId, input.name)) {
    throw new ConflictError("A department with this name already exists at this site.");
  }

  const created = await mutateConfiguration(req.user, "departments", null, client => insertDepartment(siteId, input.name, client));
  res.status(201).json({ success: true, data: created });
});

export const update = asyncHandler(async (req, res) => {
  const input = parseBody(updateDepartmentSchema, req.body);
  const department = await findDepartmentById(req.params.id);
  if (!department) throw new NotFoundError("Department not found.");

  const scope = employeeSiteFilter(req.user);
  if (scope !== null && scope !== department.site_id) {
    throw new NotFoundError("Department not found.");
  }

  if (input.isActive === false && (await hasActiveAssignments(department.id))) {
    throw new ConflictError("Cannot archive a department with active employees assigned. Reassign them first.");
  }

  if (input.name && (await nameExistsForSite(department.site_id, input.name, department.id))) {
    throw new ConflictError("A department with this name already exists at this site.");
  }

  const updated = await mutateConfiguration(req.user, "departments", department.id, client => updateDepartmentFields(department.id, input, client));
  res.status(200).json({ success: true, data: updated });
});

// V2.1 Phase C: delete only what was never used; the foreign keys refuse
// anything still referenced (historical records keep their links).
export const remove = asyncHandler(async (req, res) => {
  const row = await findDepartmentById(req.params.id);
  if (!row) throw new NotFoundError("Department not found.");
  const scope = employeeSiteFilter(req.user);
  if (scope !== null && scope !== row.site_id) throw new NotFoundError("Department not found.");
  try {
    await mutateConfiguration(req.user, "departments", row.id, async (client) => {
      await client.query("DELETE FROM departments WHERE id = $1", [row.id]);
      return { id: row.id };
    });
  } catch (error) {
    if (error?.code === "23503") throw new ConflictError("This department is used by existing records. Archive it instead.");
    throw error;
  }
  res.status(200).json({ success: true, data: { id: row.id, deleted: true } });
});
