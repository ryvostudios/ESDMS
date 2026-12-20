import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { findDepartmentById } from "../departments/departments.repository.js";
import {
  resolveCatalogDepartmentId,
  resolveListDepartmentScope,
  assertCatalogEntryManageable,
} from "./material-catalog.authorization.js";
import {
  listActiveUnitsOfMeasure,
  findCompanyItemById,
  findCompanyItemByNormalizedName,
  searchCompanyItems,
  findSimilarCompanyItems,
  insertCompanyItem,
  catalogEntryExists,
  insertCatalogEntry,
  findCatalogEntryById,
  updateCatalogEntryFields,
  hasActiveCatalogEntries,
  updateCompanyItemFields,
  listCatalogForDepartment,
} from "./material-catalog.repository.js";

async function assertDepartmentUsable(departmentId) {
  const department = await findDepartmentById(departmentId);
  if (!department || !department.is_active) {
    throw new ValidationError("Invalid department.");
  }
}

export function listUnitsOfMeasure() {
  return listActiveUnitsOfMeasure();
}

export async function listCatalog(actor, { departmentId, search, includeInactive, page, pageSize }) {
  const { departmentId: scope, unfiltered } = resolveListDepartmentScope(actor, departmentId);

  // A scoped actor with no department assigned has nothing to show — this
  // must short-circuit here rather than reach the repository, where a null
  // scope means "unfiltered" (see material-catalog.authorization.js).
  if (!unfiltered && !scope) {
    return { rows: [], total: 0 };
  }

  const canSeeInactive = includeInactive === "true" && actor.permissions.has("material_catalog.manage");

  return listCatalogForDepartment(scope, {
    search,
    includeInactive: canSeeInactive,
    page,
    pageSize,
  });
}

export async function searchItems(actor, { q, departmentId }) {
  const { departmentId: scope } = resolveListDepartmentScope(actor, departmentId);
  return searchCompanyItems(q, scope);
}

export async function createCatalogEntry(actor, input) {
  const departmentId = resolveCatalogDepartmentId(actor, input.departmentId);
  await assertDepartmentUsable(departmentId);

  return withTransaction(async (client) => {
    let companyItem;
    let possibleDuplicates = [];

    if (input.companyItemId) {
      companyItem = await findCompanyItemById(input.companyItemId);
      if (!companyItem || !companyItem.is_active) {
        throw new ValidationError("Invalid company item.");
      }
    } else {
      // A Company Item is the GLOBAL physical identity, and previous-purchase
      // price comparison keys on its exact id. An exact normalized match is
      // therefore not a "possible duplicate" to warn about — it IS the same
      // item, and creating a second identity for it permanently fragments
      // that item's purchase history.
      //
      // This check previously existed inverted: the warning list explicitly
      // FILTERED OUT exact-name matches, so the one case that had to be
      // caught was the only one silently allowed.
      const existing = await findCompanyItemByNormalizedName(input.newItem.name, client);
      if (existing) {
        throw new ConflictError(
          existing.merged_into_id
            ? `"${existing.name}" was merged into "${existing.merged_into_name}". Add that item to this department's catalog instead.`
            : existing.is_active
            ? `"${existing.name}" already exists as a company item. Add that item to this department's catalog instead of creating a second one.`
            : `"${existing.name}" already exists as an archived company item. Restore it instead of creating a second one, so its purchase history stays intact.`,
        );
      }

      // Similar-but-different names stay a warning, never a block: two
      // genuinely distinct materials may legitimately have similar names, and
      // deciding they are the same physical thing is a business judgement
      // (docs/INVERSE_ACTION_AUDIT.md). Only the exact normalized identity
      // above is enforced.
      possibleDuplicates = await findSimilarCompanyItems(input.newItem.name, departmentId);

      companyItem = await insertCompanyItem(client, {
        name: input.newItem.name,
        description: input.newItem.description,
        createdByUserId: actor.id,
      });
    }

    if (await catalogEntryExists(departmentId, companyItem.id)) {
      throw new ConflictError("This material is already in the department catalog.");
    }

    const entry = await insertCatalogEntry(client, {
      departmentId,
      companyItemId: companyItem.id,
      defaultUomId: input.defaultUomId,
      createdByUserId: actor.id,
    });

    return { entry, companyItem, possibleDuplicates };
  });
}

export async function updateCatalogEntry(actor, id, input) {
  const entry = await findCatalogEntryById(id);
  if (!entry) throw new NotFoundError("Catalog entry not found.");

  assertCatalogEntryManageable(actor, entry);

  if (input.isActive === true) {
    const companyItem = await findCompanyItemById(entry.company_item_id);
    if (!companyItem?.is_active) {
      throw new ConflictError("Reactivate the Company Item before restoring it to a department catalog.");
    }
  }

  return updateCatalogEntryFields(id, input);
}

export async function updateCompanyItem(actor, id, input) {
  if (actor.role !== "CEO" && !actor.permissions.has("material_catalog.all_departments")) {
    throw new ForbiddenError("Company-wide material management permission is required.");
  }

  return withTransaction(async (client) => {
    const item = await findCompanyItemById(id, client);
    if (!item) throw new NotFoundError("Company item not found.");
    if (item.merged_into_id && input.isActive === true) throw new ConflictError("This item was merged into another item and can't be restored. Use the surviving item.");

    // A rename must not be able to collide two identities together. The
    // database index is the authority either way; checking here turns what
    // would be a unique-violation 500 into the same actionable conflict the
    // create path gives.
    if (input.name !== undefined) {
      const existing = await findCompanyItemByNormalizedName(input.name, client);
      if (existing && existing.id !== id) {
        throw new ConflictError(`"${existing.name}" already exists as a company item.`);
      }
    }

    if (input.isActive === false && item.is_active && await hasActiveCatalogEntries(id, client)) {
      throw new ConflictError("Remove this material from every active department catalog before archiving the Company Item.");
    }

    return updateCompanyItemFields(client, id, input);
  });
}

// V2.1 Phase F: merge a duplicate company item into the surviving one.
// History is never rewritten: demand and IPO lines keep their original item
// and name snapshot, the duplicate's catalog entries are archived (not moved),
// and the survivor is added to any department that ordered the duplicate.
export async function mergeCompanyItem(actor, duplicateId, { intoItemId, reason }) {
  if (actor.role !== "CEO" && !actor.permissions.has("material_catalog.all_departments")) {
    throw new ForbiddenError("Company-wide material management permission is required.");
  }
  if (duplicateId === intoItemId) throw new ValidationError("Choose a different item to keep.");
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT id, name, is_active, merged_into_id FROM company_items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [[duplicateId, intoItemId]]);
    const duplicate = rows.find((r) => r.id === duplicateId);
    const survivor = rows.find((r) => r.id === intoItemId);
    if (!duplicate || !survivor) throw new NotFoundError("Company item not found.");
    if (duplicate.merged_into_id) throw new ConflictError("This item has already been merged.");
    if (!survivor.is_active || survivor.merged_into_id) throw new ConflictError("The item to keep must be active and not merged itself.");
    const { rows: entries } = await client.query(
      "SELECT id, department_id, default_uom_id, is_active FROM department_material_catalog WHERE company_item_id = $1 FOR UPDATE", [duplicateId]);
    let added = 0;
    for (const entry of entries) {
      if (!entry.is_active) continue;
      const inserted = await client.query(
        `INSERT INTO department_material_catalog (department_id, company_item_id, default_uom_id, created_by_user_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT (department_id, company_item_id) DO UPDATE SET is_active = true, updated_at = now() RETURNING id`,
        [entry.department_id, intoItemId, entry.default_uom_id, actor.id]);
      added += inserted.rowCount;
    }
    await client.query("UPDATE department_material_catalog SET is_active = false, updated_at = now() WHERE company_item_id = $1", [duplicateId]);
    await client.query("UPDATE company_items SET is_active = false, merged_into_id = $2, merged_at = now(), updated_at = now() WHERE id = $1", [duplicateId, intoItemId]);
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "COMPANY_ITEM_MERGED", metadata: {
      duplicate: { id: duplicateId, name: duplicate.name }, survivor: { id: intoItemId, name: survivor.name }, reason, catalogEntriesArchived: entries.length, catalogEntriesAdded: added } });
    return { mergedInto: intoItemId, catalogEntriesArchived: entries.length, catalogEntriesAdded: added };
  });
}
