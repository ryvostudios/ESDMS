export const shorthands = undefined;

// V2 Phase 2C — company-defined roles (docs/v2/DECISIONS.md V2-ADR-006).
// Existing roles become read-only SYSTEM roles with unchanged permissions.
// field_audience replaces role-NAME checks for custom-field/profile
// visibility with an explicit, exact mapping for the existing roles.
export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE roles
      ADD COLUMN description varchar(500) NOT NULL DEFAULT '',
      ADD COLUMN is_system boolean NOT NULL DEFAULT false,
      ADD COLUMN field_audience varchar(20) NOT NULL DEFAULT 'NONE'
        CHECK (field_audience IN ('ALL','HR','MANAGEMENT','NONE')),
      ADD COLUMN site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      ADD COLUMN created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

    UPDATE roles SET is_system = true,
      field_audience = CASE name WHEN 'CEO' THEN 'ALL' WHEN 'HR' THEN 'HR' WHEN 'UPPER_MANAGEMENT' THEN 'MANAGEMENT' ELSE 'NONE' END,
      description = CASE name
        WHEN 'CEO' THEN 'Company-wide authority. Protected: never assignable through the application.'
        WHEN 'UPPER_MANAGEMENT' THEN 'Site-wide operational visibility and demand management review.'
        WHEN 'HR' THEN 'Employee records, workforce configuration, documents, leave and rotation.'
        WHEN 'EMPLOYEE' THEN 'Ordinary employee: only explicitly granted self-service.'
        WHEN 'ADMIN' THEN 'Site administration, including fallback receiving custody.'
        WHEN 'SITE_MANAGER' THEN 'Site-wide Gate Pass oversight.'
        WHEN 'TEAM_LEAD' THEN 'Own department: demands, gate pass requests and receiving confirmation.'
        WHEN 'GATE_GUARD' THEN 'Gate Keeper: verify, exit and return at the gate.'
        ELSE '' END;

    ALTER TABLE roles ADD CONSTRAINT roles_all_audience_is_ceo CHECK (field_audience <> 'ALL' OR name = 'CEO');
    ALTER TABLE roles ADD CONSTRAINT roles_system_company_wide CHECK (NOT is_system OR site_id IS NULL);
    ALTER TABLE roles ADD CONSTRAINT roles_name_length CHECK (length(btrim(name)) BETWEEN 2 AND 60);
    CREATE UNIQUE INDEX roles_name_ci_key ON roles (lower(btrim(name)));

    -- System role identity can't drift through the application.
    CREATE FUNCTION roles_protect_system() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public, pg_temp AS $fn$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'roles are archived, never deleted';
      END IF;
      IF OLD.is_system AND (NEW.name IS DISTINCT FROM OLD.name OR NOT NEW.is_system
          OR NEW.field_audience IS DISTINCT FROM OLD.field_audience OR NEW.site_id IS NOT NULL) THEN
        RAISE EXCEPTION 'system roles cannot be renamed or reclassified';
      END IF;
      IF NOT OLD.is_system AND NEW.is_system THEN
        RAISE EXCEPTION 'a custom role cannot become a system role';
      END IF;
      RETURN NEW;
    END $fn$;
    REVOKE ALL ON FUNCTION roles_protect_system() FROM PUBLIC;
    CREATE TRIGGER roles_protect_system BEFORE UPDATE OR DELETE ON roles
      FOR EACH ROW EXECUTE FUNCTION roles_protect_system();

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('roles.view', 'View application roles, the full permission catalog, role usage and role change history.', 'View Roles & Permission Catalog', 'Users & Access'),
      ('roles.manage', 'Create, edit, duplicate and archive company roles, limited to permissions you are allowed to delegate.', 'Manage Custom Roles', 'Users & Access');
    -- Viewing is broad; managing is reserved governance authority that the CEO
    -- delegates explicitly (users.authorization.js), so no existing account's
    -- authority or administrability changes with this migration.
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'roles.view'
       WHERE r.name IN ('CEO','HR','UPPER_MANAGEMENT');
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'roles.manage' WHERE r.name = 'CEO';

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''ROLE_CREATED'',''ROLE_UPDATED'',''ROLE_ARCHIVED'',''ROLE_RESTORED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED','ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED')
        THEN NEW.scope_site_id := (NEW.metadata->>'siteId')::uuid;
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
  throw new Error("Custom roles are forward-only; preserve roles, assignments and audit history.");
}
