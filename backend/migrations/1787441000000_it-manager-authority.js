export const shorthands = undefined;

// V2 Phase 2D — protected IT Manager authority (docs/v2/DECISIONS.md V2-ADR-007).
// A job title never grants it: HR requests, the CEO approves (or the one-time
// operator bootstrap script designates the first IT Manager).
export async function up(pgm) {
  pgm.sql(`
    INSERT INTO roles (name, description, is_system, field_audience)
    VALUES ('IT_MANAGER', 'Protected IT Manager / System Administrator: company-wide application administration. Assigned only through CEO approval or the one-time bootstrap. Grants no business-data access.', true, 'NONE');

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('it_authority.request', 'Ask the CEO to grant protected IT Manager authority to an employee.', 'Request IT Manager Authority', 'Users & Access'),
      ('it_authority.approve', 'Approve, reject or revoke protected IT Manager authority.', 'Approve IT Manager Authority', 'Users & Access');

    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('it_authority.request','it_authority.approve') WHERE r.name = 'CEO';
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'it_authority.request' WHERE r.name = 'HR';

    -- Administration only: no employee, compensation, procurement or other
    -- business-data permission.
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON (
        p.code LIKE 'cms.%' OR p.code LIKE 'modules.%' OR p.code LIKE 'roles.%' OR p.code LIKE 'users.%'
        OR p.code LIKE 'permission_overrides.%' OR p.code IN ('departments.manage','positions.manage'))
      WHERE r.name = 'IT_MANAGER';

    CREATE TABLE it_authority_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      requested_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 3),
      status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
      decided_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      decision_reason varchar(500),
      decided_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((status = 'PENDING') = (decided_at IS NULL)),
      CHECK (requested_by_user_id IS DISTINCT FROM target_user_id),
      CHECK (decided_by_user_id IS DISTINCT FROM target_user_id)
    );
    CREATE UNIQUE INDEX it_authority_requests_one_pending ON it_authority_requests(target_user_id) WHERE status = 'PENDING';
    ALTER TABLE it_authority_requests ENABLE ROW LEVEL SECURITY;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''IT_AUTHORITY_REQUESTED'',''IT_AUTHORITY_GRANTED'',''IT_AUTHORITY_REJECTED'',''IT_AUTHORITY_REVOKED''))';
    END $$;
  `);
}

export async function down() {
  throw new Error("IT Manager authority is forward-only; preserve assignments and audit history.");
}
