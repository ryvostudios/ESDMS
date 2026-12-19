export const shorthands = undefined;

// V2 Phase 2A — module lifecycle state (docs/v2/DECISIONS.md V2-ADR-005).
// Module definitions are trusted code (src/**/*.module.js); only their
// lifecycle state is data. No row means ENABLED, so every existing module
// stays enabled after this migration. Rows are never deleted: re-enabling
// updates the row, and every change is in governance_audit_log.
export async function up(pgm) {
  pgm.sql(`
    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('modules.view', 'View module states, dependencies and change history in Module Management.', 'View Module Management', 'System Administration'),
      ('modules.manage', 'Enable, disable, make read-only or place modules in maintenance, company-wide or per site.', 'Manage Module States', 'System Administration');
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('modules.view','modules.manage') WHERE r.name = 'CEO';

    CREATE TABLE module_states (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      module_id varchar(64) NOT NULL CHECK (module_id ~ '^[a-z][a-z0-9_]{1,63}$'),
      site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      state varchar(20) NOT NULL CHECK (state IN ('ENABLED','READ_ONLY','DISABLED','MAINTENANCE')),
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
      -- Nullable like cms_settings.updated_by_user_id: the non-production reset
      -- removes QA users but keeps configuration; the audit log keeps the actor.
      changed_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      changed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
    );
    CREATE UNIQUE INDEX module_states_company_key ON module_states(module_id) WHERE site_id IS NULL;
    CREATE UNIQUE INDEX module_states_site_key ON module_states(module_id, site_id) WHERE site_id IS NOT NULL;
    ALTER TABLE module_states ENABLE ROW LEVEL SECURITY;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action = ''MODULE_STATE_CHANGED'')';
    END $$;

    -- Module changes are scoped like configuration changes: to the affected
    -- site, or company-wide (NULL) when no site is given.
    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED') THEN NEW.scope_site_id := (NEW.metadata->>'siteId')::uuid;
      ELSE
        NEW.scope_site_id := COALESCE(
          (SELECT site_id FROM users WHERE id=NEW.target_user_id),
          (SELECT primary_site_id FROM employees WHERE id=NEW.target_employee_id),
          (SELECT site_id FROM users WHERE id=NEW.actor_user_id));
      END IF;
      RETURN NEW;
    END $fn$;
  `);
}

export async function down() {
  throw new Error("Module registry state is forward-only; preserve module configuration and audit history.");
}
