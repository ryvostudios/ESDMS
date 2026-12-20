// D-SET V2.1 Phase B: temporary delegation, administrative capability
// bundles and account-administration permissions.
//
// 1. Optional starts_at / expires_at on individual GRANT overrides and on
//    capability-bundle assignments. They are evaluated on every request by
//    the single effective-permission query, so expiry needs no job. DENY
//    overrides stay permanent.
// 2. Two administrative bundles built only from existing, non-confidential,
//    non-protected permissions. Bundles for documents, records, data
//    management and retention follow in the phases that create their
//    permissions.
// 3. Permissions and audit actions for email change, required password
//    change and administrative password reset.
export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE user_permission_overrides
      ADD COLUMN starts_at timestamptz,
      ADD COLUMN expires_at timestamptz,
      ADD CONSTRAINT user_permission_overrides_window_order CHECK (starts_at IS NULL OR expires_at IS NULL OR expires_at > starts_at),
      ADD CONSTRAINT user_permission_overrides_window_grant_only CHECK (effect = 'GRANT' OR (starts_at IS NULL AND expires_at IS NULL));
    ALTER TABLE user_permission_bundle_assignments
      ADD COLUMN starts_at timestamptz,
      ADD COLUMN expires_at timestamptz,
      ADD CONSTRAINT user_permission_bundle_assignments_window_order CHECK (starts_at IS NULL OR expires_at IS NULL OR expires_at > starts_at);

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) ||
        ' OR action IN (''USER_EMAIL_CHANGED'',''PASSWORD_CHANGE_REQUIRED'',''USER_PASSWORD_RESET''))';
    END $$;

    INSERT INTO permissions (code, description, display_name, category) VALUES
      ('users.email.change', 'Change a user''s sign-in email address, with a recorded reason.', 'Change Sign-in Email', 'Users & Access'),
      ('users.require_password_change', 'Make a user choose a new password at their next sign-in; signs them out everywhere.', 'Require Password Change', 'Users & Access'),
      ('users.password.reset', 'Issue a one-time temporary password for a user who cannot sign in; signs them out everywhere.', 'Reset User Password', 'Users & Access')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('users.email.change','users.require_password_change','users.password.reset')
       WHERE r.name IN ('CEO', 'IT_MANAGER') ON CONFLICT DO NOTHING;

    INSERT INTO permission_bundles (code, display_name, description) VALUES
      ('ADMIN_ACCESS', 'Administration: Users & Access', 'Manage user accounts, sign-in administration, roles and individual permissions. Grants no confidential HR or financial data.'),
      ('ADMIN_CONFIGURATION', 'Administration: Configuration', 'Manage organization, workforce and policy settings, dashboards, notifications, modules, branding and content. Grants no confidential HR or financial data.')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO permission_bundle_permissions (bundle_id, permission_id)
      SELECT b.id, p.id FROM permission_bundles b JOIN permissions p ON p.code = ANY(ARRAY[
        'users.view','users.create','users.update','users.activate','users.deactivate','users.regenerate_temp_password',
        'users.sessions.revoke','users.export','users.email.change','users.require_password_change','users.password.reset',
        'permission_overrides.view','permission_overrides.manage','roles.view','roles.manage'])
       WHERE b.code = 'ADMIN_ACCESS'
    ON CONFLICT DO NOTHING;
    INSERT INTO permission_bundle_permissions (bundle_id, permission_id)
      SELECT b.id, p.id FROM permission_bundles b JOIN permissions p ON p.code = ANY(ARRAY[
        'departments.manage','positions.manage','employment_types.manage','workforce.configuration.manage','rotation.manage','leave.manage',
        'dashboard.configure','dashboard.announcement','notifications.manage','modules.view','modules.manage',
        'cms.system.view','cms.audit.view','cms.permissions.view','cms.permissions.manage','cms.branding.manage','cms.content.manage','cms.integrations.view'])
       WHERE b.code = 'ADMIN_CONFIGURATION'
    ON CONFLICT DO NOTHING;
  `);
}

export async function down() {
  throw new Error("Administration Phase B is forward-only.");
}
