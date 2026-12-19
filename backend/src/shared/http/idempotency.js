import pool from "../../config/database.js";
import { ValidationError } from "../errors/app-error.js";

// Create idempotency (Phase 9.1, A-4). The client sends one Idempotency-Key
// (a UUID) per submission and repeats it on retry. Keys are stored on the
// created row, unique per creating user, so:
//   - a retry after a lost response or a post-commit error returns the row
//     already created instead of a second one;
//   - concurrent identical submissions serialize on the unique index and
//     resolve to one row;
//   - another user's key never finds someone else's row.
// The header is optional: requests without it behave exactly as before.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TABLES = new Set(["gate_passes", "material_demands"]);

export function idempotencyKey(req) {
  const value = req.get("idempotency-key");
  if (value === undefined) return null;
  if (!UUID.test(value)) throw new ValidationError("Idempotency-Key must be a UUID.");
  return value.toLowerCase();
}

export async function createdByRequest(table, actorId, key, executor = pool) {
  if (!key) return null;
  if (!TABLES.has(table)) throw new Error("Unsupported idempotent table.");
  const { rows: [row] } = await executor.query(
    `SELECT id FROM ${table} WHERE created_by_user_id = $1 AND client_request_id = $2`, [actorId, key]);
  return row?.id ?? null;
}

// Runs `create` (which inserts with the key); if a concurrent request with
// the same key committed first, returns that row's id instead.
export async function createOnce(table, actorId, key, create) {
  try {
    return await create();
  } catch (error) {
    const existing = key && error?.code === "23505" && error?.constraint === `${table}_client_request_uniq`
      ? await createdByRequest(table, actorId, key) : null;
    if (existing) return existing;
    throw error;
  }
}
