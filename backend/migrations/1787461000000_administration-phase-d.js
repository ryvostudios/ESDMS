// D-SET V2.1 Phase D: business record corrections and account administration.
export const shorthands = undefined;

const AUDIT_ACTIONS = ["USER_DETAILS_CHANGED", "NOTIFICATION_VOIDED"];

export async function up(pgm) {
  pgm.sql(`
    -- Security monitoring: dormant-account detection (set on each successful sign-in).
    ALTER TABLE users ADD COLUMN last_sign_in_at timestamptz;

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action IN (${AUDIT_ACTIONS.map((a) => `''${a}''`).join(",")}))';
    END $$;
  `);
}

export async function down() {
  throw new Error("Administration Phase D is forward-only.");
}
