export const shorthands = undefined;

// V2 Phase 7 — Reports & Exports Center (docs/v2/REPORTS.md, DECISIONS
// V2-ADR-014). Export history stores metadata only (never file contents);
// saved configurations store report ids and filters only, revalidated on
// every use. Both are archived, never deleted, by the runtime role.
export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE report_exports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reports jsonb NOT NULL CHECK (jsonb_typeof(reports) = 'array' AND jsonb_array_length(reports) BETWEEN 1 AND 20),
      format varchar(10) NOT NULL CHECK (format IN ('XLSX','COMBINED','ZIP')),
      trigger varchar(10) NOT NULL DEFAULT 'USER' CHECK (trigger IN ('USER','ARCHIVE')),
      status varchar(10) NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','FAILED','REJECTED')),
      record_counts jsonb,
      size_bytes integer,
      error varchar(300),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at timestamptz
    );
    CREATE INDEX report_exports_user ON report_exports (user_id, created_at DESC);

    CREATE TABLE report_saved_configs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      name varchar(100) NOT NULL CHECK (length(btrim(name)) >= 1),
      reports jsonb NOT NULL CHECK (jsonb_typeof(reports) = 'array' AND jsonb_array_length(reports) BETWEEN 1 AND 20),
      format varchar(10) NOT NULL CHECK (format IN ('XLSX','COMBINED','ZIP')),
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX report_saved_configs_name ON report_saved_configs (user_id, lower(name)) WHERE archived_at IS NULL;

    ALTER TABLE report_exports ENABLE ROW LEVEL SECURITY;
    ALTER TABLE report_saved_configs ENABLE ROW LEVEL SECURITY;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('report_center.audit', 'See every user''s report export history (report names, filters, times, counts). Grants no access to report contents.', 'Review Export History', 'Reports'),
      ('users.export', 'Export user accounts, roles, permission assignments and overrides you can already view. Never includes passwords, tokens or MFA data.', 'Export Access Reports', 'Users & Access'),
      ('cms.audit.export', 'Export governance audit and module lifecycle history you can already view.', 'Export Audit History', 'System Administration'),
      ('gate_pass.export', 'Export gate pass registers within your gate pass scope.', 'Export Gate Pass Reports', 'Gate Pass'),
      ('driver.export', 'Export the driver register.', 'Export Driver Register', 'Fleet'),
      ('vehicle.export', 'Export the vehicle register.', 'Export Vehicle Register', 'Fleet'),
      ('material_catalog.export', 'Export the material catalogue within your catalogue scope.', 'Export Material Catalogue', 'Material Catalog')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('report_center.audit','users.export','cms.audit.export') WHERE r.name IN ('CEO','IT_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'gate_pass.export' WHERE r.name IN ('ADMIN','SITE_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('driver.export','vehicle.export') WHERE r.name IN ('ADMIN','CEO','SITE_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'material_catalog.export' WHERE r.name IN ('ADMIN','CEO','SITE_MANAGER','TEAM_LEAD') ON CONFLICT DO NOTHING;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''REPORT_EXPORTED''))';
    END $$;
  `);
}

export async function down() {
  throw new Error("The Reports & Exports Center tables are forward-only.");
}
