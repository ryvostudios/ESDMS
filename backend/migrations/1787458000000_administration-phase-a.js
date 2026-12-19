// D-set V2.1 Phase A: administration safety foundations.
//
// 1. Governance audit actions for the new administrative operations.
// 2. Employee IDs unique regardless of letter case, plus an optimistic
//    concurrency revision on employees for the audited Employee ID change.
// 3. Recoverable withdrawal of employee document versions, with a recycle-bin
//    index (documents only in Phase A).
// 4. A database-enforced "at least one active CEO" invariant that cannot be
//    bypassed by concurrent transactions (write skew): every change to the
//    active-CEO population updates ONE counter row, so concurrent changes
//    serialize on that row and the CHECK sees the true remaining count.
// 5. Permissions for the new operations.
export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    -- 1. Audit actions (extends the existing CHECK without restating it).
    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) ||
        ' OR action IN (''EMPLOYEE_ID_CHANGED'',''SESSIONS_REVOKED'',''DOCUMENT_WITHDRAWN'',''DOCUMENT_RESTORED'',''CONTRACT_DRAFT_DELETED''))';
    END $$;

    -- 2. Employee IDs: unique ignoring case (fails closed if a case-only
    -- duplicate already exists, so it is never silently merged).
    CREATE UNIQUE INDEX employees_employee_code_ci_uniq ON employees (lower(employee_code));
    ALTER TABLE employees ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

    -- 3. Document withdrawal (the file and row are kept; recoverable).
    ALTER TABLE employee_documents
      ADD COLUMN withdrawn_at timestamptz,
      ADD COLUMN withdrawn_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      ADD COLUMN withdrawal_reason varchar(500),
      ADD CONSTRAINT employee_documents_withdrawal_consistent CHECK (
        (withdrawn_at IS NULL AND withdrawn_by_user_id IS NULL AND withdrawal_reason IS NULL)
        OR (withdrawn_at IS NOT NULL AND withdrawn_by_user_id IS NOT NULL AND length(btrim(withdrawal_reason)) >= 5));

    CREATE TABLE recycle_bin_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      entity_type varchar(40) NOT NULL CHECK (entity_type IN ('EMPLOYEE_DOCUMENT')),
      entity_id uuid NOT NULL,
      employee_id uuid REFERENCES employees(id) ON DELETE RESTRICT,
      site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 5),
      deleted_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      deleted_at timestamptz NOT NULL DEFAULT now(),
      restored_at timestamptz,
      restored_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      CONSTRAINT recycle_bin_items_restore_consistent CHECK ((restored_at IS NULL) = (restored_by_user_id IS NULL))
    );
    CREATE UNIQUE INDEX recycle_bin_items_one_open ON recycle_bin_items (entity_type, entity_id) WHERE restored_at IS NULL;
    CREATE INDEX recycle_bin_items_open_recent ON recycle_bin_items (deleted_at DESC) WHERE restored_at IS NULL;
    ALTER TABLE public.recycle_bin_items ENABLE ROW LEVEL SECURITY;

    -- 4. Last-CEO invariant. Owner-only: the runtime login has no privilege
    -- on this table; only the SECURITY DEFINER trigger below maintains it.
    CREATE TABLE platform_invariants (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      active_ceo_count integer NOT NULL CHECK (active_ceo_count >= 0),
      ceo_protection_enforced boolean NOT NULL DEFAULT false,
      CONSTRAINT platform_invariants_last_active_ceo CHECK (NOT ceo_protection_enforced OR active_ceo_count >= 1)
    );
    ALTER TABLE public.platform_invariants ENABLE ROW LEVEL SECURITY;
    INSERT INTO platform_invariants (active_ceo_count, ceo_protection_enforced)
      SELECT count(*), count(*) >= 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'CEO' AND u.is_active;

    CREATE FUNCTION users_track_active_ceo() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      was_ceo boolean := false;
      is_ceo boolean := false;
      delta integer;
    BEGIN
      IF TG_OP IN ('UPDATE', 'DELETE') THEN
        was_ceo := OLD.is_active AND EXISTS (SELECT 1 FROM roles WHERE id = OLD.role_id AND name = 'CEO');
      END IF;
      IF TG_OP IN ('INSERT', 'UPDATE') THEN
        is_ceo := NEW.is_active AND EXISTS (SELECT 1 FROM roles WHERE id = NEW.role_id AND name = 'CEO');
      END IF;
      delta := is_ceo::int - was_ceo::int;
      IF delta <> 0 THEN
        -- Row lock on the single counter serializes concurrent changes; the
        -- CHECK then rejects any change that would leave no active CEO.
        UPDATE platform_invariants
           SET active_ceo_count = active_ceo_count + delta,
               ceo_protection_enforced = ceo_protection_enforced OR active_ceo_count + delta >= 1
         WHERE singleton;
      END IF;
      RETURN NULL;
    END $fn$;
    REVOKE EXECUTE ON FUNCTION users_track_active_ceo() FROM PUBLIC;
    CREATE TRIGGER users_track_active_ceo
      AFTER INSERT OR DELETE OR UPDATE OF is_active, role_id ON users
      FOR EACH ROW EXECUTE FUNCTION users_track_active_ceo();

    -- 5. Permissions.
    INSERT INTO permissions (code, description, display_name, category) VALUES
      ('employees.id_change', 'Change an employee''s Employee ID with a recorded reason. Linked records keep their internal identity.', 'Change Employee ID', 'Employees'),
      ('users.sessions.revoke', 'Sign a user out of every device immediately (all current sign-ins and confirmations end).', 'Sign Users Out Everywhere', 'Users & Access'),
      ('employee_documents.withdraw', 'Withdraw a mistakenly uploaded document version into the recycle bin, and restore it.', 'Withdraw and Restore Documents', 'Employee Documents')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('employees.id_change', 'employee_documents.withdraw')
       WHERE r.name IN ('CEO', 'HR') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'users.sessions.revoke'
       WHERE r.name IN ('CEO', 'IT_MANAGER') ON CONFLICT DO NOTHING;
  `);
}

export async function down() {
  throw new Error("Administration Phase A is forward-only.");
}
