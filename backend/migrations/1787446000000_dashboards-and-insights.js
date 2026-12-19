export const shorthands = undefined;

// V2 Phase 5 — dashboards and Workforce Insights (docs/v2/DASHBOARDS.md,
// DECISIONS V2-ADR-012). Aggregation only: no employee, attendance, leave or
// rotation data is duplicated. New state is user preferences, an
// application-wide dashboard setting, advisory staffing thresholds and
// Rotation's own progress snapshot.
export async function up(pgm) {
  pgm.sql(`
    -- Personal layout. Never grants anything: the server filters every
    -- widget by permission and module state before applying preferences.
    CREATE TABLE dashboard_preferences (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      hidden_widgets varchar(80)[] NOT NULL DEFAULT '{}' CHECK (cardinality(hidden_widgets) <= 50),
      widget_order varchar(80)[] NOT NULL DEFAULT '{}' CHECK (cardinality(widget_order) <= 50),
      default_period varchar(8) CHECK (default_period IN ('TODAY','7D','30D','90D')),
      saved_filters jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(saved_filters) = 'object' AND length(saved_filters::text) <= 4000),
      revision integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Application-wide defaults (IT Manager / CEO): optional widgets hidden
    -- for everyone, and the default reporting period.
    CREATE TABLE dashboard_settings (
      id boolean PRIMARY KEY DEFAULT true CHECK (id),
      default_period varchar(8) NOT NULL DEFAULT 'TODAY' CHECK (default_period IN ('TODAY','7D','30D','90D')),
      disabled_widgets varchar(80)[] NOT NULL DEFAULT '{}' CHECK (cardinality(disabled_widgets) <= 50),
      revision integer NOT NULL DEFAULT 1,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO dashboard_settings DEFAULT VALUES;

    -- Advisory minimum staffing per site (department NULL) or department.
    -- No company figure is seeded (OPEN_DECISIONS P-09).
    CREATE TABLE staffing_thresholds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
      department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
      min_available integer NOT NULL CHECK (min_available BETWEEN 1 AND 10000),
      is_active boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX staffing_thresholds_scope ON staffing_thresholds (site_id, COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid));

    -- Rotation's own progress snapshot, written by its accrual run, so
    -- dashboards never recompute cycles per employee.
    ALTER TABLE rotation_enrollments
      ADD COLUMN progress_units integer CHECK (progress_units >= 0),
      ADD COLUMN progress_as_of date;

    ALTER TABLE dashboard_preferences ENABLE ROW LEVEL SECURITY;
    ALTER TABLE dashboard_settings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE staffing_thresholds ENABLE ROW LEVEL SECURITY;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('dashboard.configure', 'Choose application-wide dashboard defaults (default period, optional widgets hidden for everyone). Grants no data access.', 'Configure Dashboards', 'System Administration'),
      ('workforce_insights.overview', 'See the combined workforce overview (attendance, leave and rotation counts and names) for your scope. Never shows reasons, documents or pay.', 'View Workforce Overview', 'Workforce Insights'),
      ('workforce_insights.calendar', 'See the workforce availability calendar for your scope.', 'View Workforce Calendar', 'Workforce Insights'),
      ('workforce_insights.setup', 'See which employees still need attendance, rotation or leave setup, and other exceptions.', 'View Workforce Setup Exceptions', 'Workforce Insights'),
      ('workforce_insights.staffing.manage', 'Set advisory minimum staffing levels per site or department.', 'Manage Staffing Thresholds', 'Workforce Insights'),
      ('workforce_insights.export', 'Export workforce overview reports to Excel within your scope.', 'Export Workforce Overview', 'Workforce Insights')
    ON CONFLICT (code) DO NOTHING;

    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('dashboard.configure') WHERE r.name IN ('CEO','IT_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code LIKE 'workforce_insights.%' WHERE r.name IN ('CEO','HR') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('workforce_insights.overview','workforce_insights.calendar') WHERE r.name = 'UPPER_MANAGEMENT' ON CONFLICT DO NOTHING;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''DASHBOARD_SETTINGS_CHANGED'',''STAFFING_THRESHOLD_CHANGED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED','ENTITLEMENT_CONFIGURATION_CHANGED','DASHBOARD_SETTINGS_CHANGED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED','ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED',
          'ATTENDANCE_CONFIGURATION_CHANGED','ATTENDANCE_FINALIZED','ATTENDANCE_AMENDED','ATTENDANCE_CORRECTION_DECIDED','STAFFING_THRESHOLD_CHANGED')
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
  throw new Error("Dashboards and insights are forward-only.");
}
