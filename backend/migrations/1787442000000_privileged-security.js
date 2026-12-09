export const shorthands = undefined;

// V2 Phase 2E — TOTP MFA, step-up and privileged password recovery
// (docs/v2/DECISIONS.md V2-ADR-008). Secrets are AES-GCM sealed by the
// application (SECURITY_MASTER_KEY); recovery tokens and recovery codes are
// stored only as SHA-256 digests.
export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE user_mfa (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
      secret_sealed text NOT NULL,
      enabled_at timestamptz,
      last_used_step bigint NOT NULL DEFAULT 0 CHECK (last_used_step >= 0),
      recovery_code_hashes text[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE user_mfa ENABLE ROW LEVEL SECURITY;

    CREATE TABLE password_recovery_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 3),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (created_by_user_id <> user_id),
      CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
    );
    CREATE INDEX password_recovery_tokens_user ON password_recovery_tokens(user_id, created_at);
    ALTER TABLE password_recovery_tokens ENABLE ROW LEVEL SECURITY;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('security.recovery.initiate', 'Start a password recovery for another account (including the CEO, when that account has MFA). Requires your own MFA and a reason.', 'Initiate Password Recovery', 'Users & Access'),
      ('security.mfa.manage', 'Reset another account''s two-step verification after a lost authenticator. CEO and IT Manager accounts are reset only by the CEO.', 'Reset Two-Step Verification', 'Users & Access');
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('security.recovery.initiate','security.mfa.manage')
       WHERE r.name IN ('CEO','IT_MANAGER');

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''MFA_ENABLED'',''MFA_DISABLED'',''MFA_RESET'',''MFA_RECOVERY_CODE_USED'',''PASSWORD_RECOVERY_INITIATED'',''PASSWORD_RECOVERY_COMPLETED'',''STEP_UP_FAILED''))';
    END $$;
  `);
}

export async function down() {
  throw new Error("Privileged security is forward-only; preserve MFA enrollment, recovery records and audit history.");
}
