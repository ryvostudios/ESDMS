// D-SET V2.1 Phase F: safe company-item merging and master-data import audit.
// A merged duplicate is archived and points at the surviving item; history
// (demand and IPO lines, catalog entries) keeps its original references and
// name snapshots, so reports stay true to what was recorded.
export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE company_items
      ADD COLUMN merged_into_id uuid REFERENCES company_items(id) ON DELETE RESTRICT,
      ADD COLUMN merged_at timestamptz,
      ADD CONSTRAINT company_items_merge_consistent CHECK (
        (merged_into_id IS NULL AND merged_at IS NULL)
        OR (merged_into_id IS NOT NULL AND merged_at IS NOT NULL AND merged_into_id <> id AND NOT is_active));
    CREATE INDEX company_items_merged_into ON company_items (merged_into_id) WHERE merged_into_id IS NOT NULL;

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action IN (''MASTER_DATA_IMPORTED'',''COMPANY_ITEM_MERGED''))';
    END $$;
  `);
}

export async function down() {
  throw new Error("Administration Phase F is forward-only.");
}
