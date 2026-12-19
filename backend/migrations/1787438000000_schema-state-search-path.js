export const shorthands = undefined;

// SECURITY DEFINER hygiene (docs/DEFERRED_WORK.md #7, docs/v2/DECISIONS.md
// V2-ADR-002): without pg_temp listed, PostgreSQL searches it implicitly
// FIRST. The body only references qualified relations, so this was never
// exploitable, but pinning pg_temp last removes the platform-audit exception.
// Body, owner and grants are unchanged.
export async function up(pgm) {
  pgm.sql("ALTER FUNCTION public.esdms_schema_migration_state(text) SET search_path = pg_catalog, public, pg_temp;");
}

export async function down() {
  throw new Error("schema-state search_path hygiene is forward-only.");
}
