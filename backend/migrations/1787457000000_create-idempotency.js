// Phase 9.1 (A-4): a retried create (lost response, or an error after the
// commit) returns the record already created instead of a duplicate draft.
// The client sends one Idempotency-Key per submission; it is unique per
// creating user, so another user's key never resolves to their record.
export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE gate_passes ADD COLUMN client_request_id uuid;
    ALTER TABLE material_demands ADD COLUMN client_request_id uuid;
    CREATE UNIQUE INDEX gate_passes_client_request_uniq
      ON gate_passes (created_by_user_id, client_request_id) WHERE client_request_id IS NOT NULL;
    CREATE UNIQUE INDEX material_demands_client_request_uniq
      ON material_demands (created_by_user_id, client_request_id) WHERE client_request_id IS NOT NULL;
  `);
}

export async function down() {
  throw new Error("Create idempotency is forward-only; existing request keys are part of the records.");
}
