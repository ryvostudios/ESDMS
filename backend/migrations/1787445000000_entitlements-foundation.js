export const shorthands = undefined;

// V2 Phase 4 — Rotation and leave entitlements (docs/v2/ENTITLEMENTS.md,
// DECISIONS V2-ADR-011). Extends the existing rotation_policies,
// leave_types, leave_requests and employee_rotation_ledger; nothing existing
// is rewritten. No policy, allowance or balance is seeded: every amount is
// HR-entered. All entitlement arithmetic is integer centi-days (100 = 1 day).
export async function up(pgm) {
  pgm.sql(`
    CREATE FUNCTION entitlement_append_only() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public, pg_temp AS $fn$
    BEGIN
      RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
    END $fn$;
    REVOKE ALL ON FUNCTION entitlement_append_only() FROM PUBLIC;

    -- ── Rotation policies: identity (existing) + immutable versions ──────────
    ALTER TABLE rotation_policies ADD COLUMN description text;

    CREATE TABLE rotation_policy_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      policy_id uuid NOT NULL REFERENCES rotation_policies(id) ON DELETE RESTRICT,
      version integer NOT NULL CHECK (version > 0),
      effective_from date NOT NULL,
      method varchar(20) NOT NULL DEFAULT 'COMPLETED_CYCLE' CHECK (method IN ('COMPLETED_CYCLE')),
      required_units integer NOT NULL CHECK (required_units BETWEEN 100 AND 36600),
      earned_units integer NOT NULL CHECK (earned_units BETWEEN 50 AND 36600),
      -- Centi-days credited per finalized day, by attendance category.
      category_credits jsonb NOT NULL,
      expiry_months integer CHECK (expiry_months BETWEEN 1 AND 120),
      max_balance_units integer CHECK (max_balance_units > 0),
      notes text,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (policy_id, version),
      UNIQUE (policy_id, effective_from),
      CHECK (jsonb_typeof(category_credits) = 'object')
    );
    CREATE TRIGGER rotation_policy_versions_append_only BEFORE UPDATE OR DELETE ON rotation_policy_versions
      FOR EACH ROW EXECUTE FUNCTION entitlement_append_only();

    -- Accrual only runs for a confirmed enrollment (opening balance confirmed,
    -- even when zero). One open enrollment per employee.
    CREATE TABLE rotation_enrollments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      policy_id uuid NOT NULL REFERENCES rotation_policies(id) ON DELETE RESTRICT,
      accrual_from date NOT NULL,
      ended_on date,
      opening_confirmed_at timestamptz,
      opening_confirmed_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revision integer NOT NULL DEFAULT 1,
      CHECK (ended_on IS NULL OR ended_on >= accrual_from)
    );
    CREATE UNIQUE INDEX rotation_enrollments_open ON rotation_enrollments(employee_id) WHERE ended_on IS NULL;

    -- ── Leave types: identity (existing) + immutable versions ────────────────
    CREATE TABLE leave_type_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      leave_type_id uuid NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
      version integer NOT NULL CHECK (version > 0),
      effective_from date NOT NULL,
      metered boolean NOT NULL,
      annual_allowance_units integer CHECK (annual_allowance_units BETWEEN 0 AND 36600),
      allocation_basis varchar(20) NOT NULL DEFAULT 'CALENDAR_YEAR' CHECK (allocation_basis IN ('CALENDAR_YEAR','ANNIVERSARY')),
      day_counting varchar(10) NOT NULL DEFAULT 'CALENDAR' CHECK (day_counting IN ('CALENDAR','WORKING')),
      weekly_off_days smallint[] NOT NULL DEFAULT '{}',
      exclude_public_holidays boolean NOT NULL DEFAULT false,
      half_day_allowed boolean NOT NULL DEFAULT false,
      paid boolean NOT NULL DEFAULT true,
      requires_document boolean NOT NULL DEFAULT false,
      requires_reason boolean NOT NULL DEFAULT false,
      employment_type_ids uuid[],
      carry_forward boolean NOT NULL DEFAULT true,
      expiry_months integer CHECK (expiry_months BETWEEN 1 AND 120),
      notes text,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (leave_type_id, version),
      UNIQUE (leave_type_id, effective_from),
      CHECK (weekly_off_days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
      CHECK (NOT metered OR annual_allowance_units IS NOT NULL)
    );
    CREATE TRIGGER leave_type_versions_append_only BEFORE UPDATE OR DELETE ON leave_type_versions
      FOR EACH ROW EXECUTE FUNCTION entitlement_append_only();

    -- ── Requests: the existing table carries leave AND rotation requests ────
    ALTER TABLE leave_requests ALTER COLUMN leave_type_id DROP NOT NULL;
    ALTER TABLE leave_requests
      ADD COLUMN kind varchar(10) NOT NULL DEFAULT 'LEAVE' CHECK (kind IN ('LEAVE','ROTATION')),
      ADD COLUMN leave_type_version_id uuid REFERENCES leave_type_versions(id) ON DELETE RESTRICT,
      ADD COLUMN half_day boolean NOT NULL DEFAULT false,
      ADD COLUMN duration_units integer,
      ADD COLUMN metered boolean NOT NULL DEFAULT false,
      ADD COLUMN handover_notes text,
      ADD COLUMN review_stage varchar(4) NOT NULL DEFAULT 'HR' CHECK (review_stage IN ('HR','UM')),
      ADD COLUMN assigned_reviewer_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      ADD COLUMN amends_request_id uuid REFERENCES leave_requests(id) ON DELETE RESTRICT,
      ADD COLUMN cancellation_reason text,
      ADD COLUMN cancellation_requested_at timestamptz,
      ADD COLUMN cancelled_at timestamptz,
      ADD COLUMN revision integer NOT NULL DEFAULT 1,
      ADD CONSTRAINT leave_requests_kind_type_check CHECK ((kind = 'LEAVE') = (leave_type_id IS NOT NULL)),
      ADD CONSTRAINT leave_requests_half_day_check CHECK (NOT half_day OR start_date = end_date),
      ADD CONSTRAINT leave_requests_um_check CHECK (review_stage = 'HR' OR assigned_reviewer_user_id IS NOT NULL);
    ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_status_check;
    ALTER TABLE leave_requests ALTER COLUMN status TYPE varchar(24);
    ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_status_check
      CHECK (status IN ('SUBMITTED','INFO_REQUESTED','APPROVED','REJECTED','CANCELLATION_REQUESTED','CANCELLED'));
    -- Legacy rows keep their meaning: whole-day spans, never metered.
    UPDATE leave_requests SET duration_units = round(requested_days * 100)::int;
    CREATE INDEX leave_requests_queue ON leave_requests(status, review_stage, assigned_reviewer_user_id);
    CREATE INDEX leave_requests_dates ON leave_requests(employee_id, start_date, end_date);

    -- ── Ledger: immutable lots + allocations ────────────────────────────────
    CREATE TABLE entitlement_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      module varchar(10) NOT NULL CHECK (module IN ('ROTATION','LEAVE')),
      leave_type_id uuid REFERENCES leave_types(id) ON DELETE RESTRICT,
      direction varchar(6) NOT NULL CHECK (direction IN ('CREDIT','DEBIT')),
      amount_units integer NOT NULL CHECK (amount_units > 0),
      effective_date date NOT NULL,
      reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
      balance_before_units integer NOT NULL,
      balance_after_units integer NOT NULL,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((module = 'LEAVE') = (leave_type_id IS NOT NULL))
    );
    CREATE TRIGGER entitlement_adjustments_append_only BEFORE UPDATE OR DELETE ON entitlement_adjustments
      FOR EACH ROW EXECUTE FUNCTION entitlement_append_only();

    CREATE TABLE entitlement_lots (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      module varchar(10) NOT NULL CHECK (module IN ('ROTATION','LEAVE')),
      leave_type_id uuid REFERENCES leave_types(id) ON DELETE RESTRICT,
      -- 0 only for an accrual cycle completed while at the maximum balance:
      -- recorded so the cycle can never be granted retroactively later.
      amount_units integer NOT NULL CHECK (amount_units > 0 OR (amount_units = 0 AND source_type = 'ACCRUAL')),
      earned_on date NOT NULL,
      expires_on date CHECK (expires_on > earned_on),
      source_type varchar(20) NOT NULL CHECK (source_type IN ('ACCRUAL','ALLOCATION','OPENING_BALANCE','ADJUSTMENT')),
      -- Idempotency: one lot per accrual cycle / allocation period.
      source_key varchar(200) UNIQUE,
      source_reference text,
      rotation_policy_version_id uuid REFERENCES rotation_policy_versions(id) ON DELETE RESTRICT,
      leave_type_version_id uuid REFERENCES leave_type_versions(id) ON DELETE RESTRICT,
      enrollment_id uuid REFERENCES rotation_enrollments(id) ON DELETE RESTRICT,
      adjustment_id uuid REFERENCES entitlement_adjustments(id) ON DELETE RESTRICT,
      cycle_number integer,
      reason text,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      -- The only mutable columns: reversal and reconciliation markers.
      reversed_at timestamptz,
      reversed_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      reversal_reason text,
      needs_reconciliation boolean NOT NULL DEFAULT false,
      reconciliation_note text,
      reconciliation_resolved_at timestamptz,
      reconciliation_resolved_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      CHECK ((module = 'LEAVE') = (leave_type_id IS NOT NULL))
    );
    CREATE INDEX entitlement_lots_employee ON entitlement_lots(employee_id, module, leave_type_id, expires_on);

    CREATE FUNCTION entitlement_lots_guard() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public, pg_temp AS $fn$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'entitlement_lots rows are never deleted'; END IF;
      IF (NEW.employee_id, NEW.module, NEW.leave_type_id, NEW.amount_units, NEW.earned_on, NEW.expires_on, NEW.source_type,
          NEW.source_key, NEW.rotation_policy_version_id, NEW.leave_type_version_id, NEW.enrollment_id, NEW.cycle_number, NEW.created_at)
         IS DISTINCT FROM
         (OLD.employee_id, OLD.module, OLD.leave_type_id, OLD.amount_units, OLD.earned_on, OLD.expires_on, OLD.source_type,
          OLD.source_key, OLD.rotation_policy_version_id, OLD.leave_type_version_id, OLD.enrollment_id, OLD.cycle_number, OLD.created_at)
      THEN RAISE EXCEPTION 'entitlement lot amounts and dates are immutable; record an adjustment instead'; END IF;
      IF OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at THEN
        RAISE EXCEPTION 'a reversal cannot be undone'; END IF;
      RETURN NEW;
    END $fn$;
    REVOKE ALL ON FUNCTION entitlement_lots_guard() FROM PUBLIC;
    CREATE TRIGGER entitlement_lots_guard BEFORE UPDATE OR DELETE ON entitlement_lots
      FOR EACH ROW EXECUTE FUNCTION entitlement_lots_guard();

    CREATE TABLE entitlement_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      lot_id uuid NOT NULL REFERENCES entitlement_lots(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      amount_units integer NOT NULL CHECK (amount_units > 0),
      absence_date date,
      request_id uuid REFERENCES leave_requests(id) ON DELETE RESTRICT,
      adjustment_id uuid REFERENCES entitlement_adjustments(id) ON DELETE RESTRICT,
      state varchar(10) NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','RELEASED')),
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      released_at timestamptz,
      released_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      CHECK ((request_id IS NULL) <> (adjustment_id IS NULL)),
      CHECK (request_id IS NULL OR absence_date IS NOT NULL),
      CHECK ((state = 'RELEASED') = (released_at IS NOT NULL))
    );
    CREATE INDEX entitlement_allocations_lot ON entitlement_allocations(lot_id) WHERE state = 'ACTIVE';
    CREATE INDEX entitlement_allocations_request ON entitlement_allocations(request_id);
    -- A request never takes the same day twice from the same lot.
    CREATE UNIQUE INDEX entitlement_allocations_request_day ON entitlement_allocations(request_id, lot_id, absence_date) WHERE state = 'ACTIVE';

    CREATE FUNCTION entitlement_allocations_guard() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public, pg_temp AS $fn$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'entitlement_allocations rows are never deleted'; END IF;
      IF OLD.state <> 'ACTIVE' OR NEW.state <> 'RELEASED'
         OR (NEW.lot_id, NEW.employee_id, NEW.amount_units, NEW.absence_date, NEW.request_id, NEW.adjustment_id, NEW.created_at)
            IS DISTINCT FROM (OLD.lot_id, OLD.employee_id, OLD.amount_units, OLD.absence_date, OLD.request_id, OLD.adjustment_id, OLD.created_at)
      THEN RAISE EXCEPTION 'an allocation can only be released'; END IF;
      RETURN NEW;
    END $fn$;
    REVOKE ALL ON FUNCTION entitlement_allocations_guard() FROM PUBLIC;
    CREATE TRIGGER entitlement_allocations_guard BEFORE UPDATE OR DELETE ON entitlement_allocations
      FOR EACH ROW EXECUTE FUNCTION entitlement_allocations_guard();

    -- ── Request conversation and attachments (append-only) ──────────────────
    CREATE TABLE leave_request_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id uuid NOT NULL REFERENCES leave_requests(id) ON DELETE RESTRICT,
      author_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      kind varchar(14) NOT NULL CHECK (kind IN ('MESSAGE','CLARIFICATION','RESPONSE','NOTE','EVENT')),
      visibility varchar(8) NOT NULL CHECK (visibility IN ('EMPLOYEE','INTERNAL')),
      event_type varchar(40),
      body text CHECK (body IS NULL OR length(body) <= 4000),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (kind <> 'NOTE' OR visibility = 'INTERNAL'),
      CHECK (kind IN ('EVENT') OR length(btrim(body)) >= 1)
    );
    CREATE INDEX leave_request_messages_request ON leave_request_messages(request_id, created_at);
    CREATE TRIGGER leave_request_messages_append_only BEFORE UPDATE OR DELETE ON leave_request_messages
      FOR EACH ROW EXECUTE FUNCTION entitlement_append_only();

    CREATE TABLE leave_request_attachments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id uuid NOT NULL REFERENCES leave_requests(id) ON DELETE RESTRICT,
      uploaded_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      visibility varchar(8) NOT NULL CHECK (visibility IN ('EMPLOYEE','INTERNAL')),
      storage_key text NOT NULL,
      mime_type varchar(40) NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png')),
      size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
      checksum_sha256 char(64) NOT NULL,
      original_filename varchar(255),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX leave_request_attachments_request ON leave_request_attachments(request_id);
    CREATE TRIGGER leave_request_attachments_append_only BEFORE UPDATE OR DELETE ON leave_request_attachments
      FOR EACH ROW EXECUTE FUNCTION entitlement_append_only();

    -- Consumer cursors for documented event feeds (Rotation ← Attendance).
    CREATE TABLE module_event_cursors (
      consumer varchar(60) PRIMARY KEY,
      cursor_created_at timestamptz,
      cursor_id uuid,
      -- Subjects whose events arrived while their source was unavailable;
      -- reprocessed once it is available again, so nothing is lost.
      pending_subjects uuid[] NOT NULL DEFAULT '{}',
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- HR-configurable reminder thresholds (days before expiry). Suggested
    -- default 30/7/1; HR can change or clear them.
    CREATE TABLE entitlement_settings (
      id boolean PRIMARY KEY DEFAULT true CHECK (id),
      expiry_reminder_days smallint[] NOT NULL DEFAULT '{30,7,1}',
      upcoming_absence_reminders boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (1 <= ALL(expiry_reminder_days) AND 365 >= ALL(expiry_reminder_days) AND cardinality(expiry_reminder_days) <= 5)
    );
    INSERT INTO entitlement_settings DEFAULT VALUES;

    ALTER TABLE rotation_policy_versions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE rotation_enrollments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE leave_type_versions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE entitlement_adjustments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE entitlement_lots ENABLE ROW LEVEL SECURITY;
    ALTER TABLE entitlement_allocations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE leave_request_messages ENABLE ROW LEVEL SECURITY;
    ALTER TABLE leave_request_attachments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE module_event_cursors ENABLE ROW LEVEL SECURITY;
    ALTER TABLE entitlement_settings ENABLE ROW LEVEL SECURITY;

    -- ── Permissions (plain-English labels) ──────────────────────────────────
    UPDATE permissions SET display_name = 'Decide Leave and Rotation Requests',
      description = 'Approve or reject leave and rotation requests at the HR review stage.' WHERE code = 'leave.approve';
    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('rotation.self.view', 'See your own rotation balance, progress and entitlement history.', 'View My Rotation', 'Rotation'),
      ('rotation.assign', 'Assign rotation policies to employees and confirm their opening balances.', 'Assign Rotation Policies', 'Rotation'),
      ('rotation.opening_balance.manage', 'Record and import opening rotation balances.', 'Manage Opening Rotation Balances', 'Rotation'),
      ('rotation.export', 'Export rotation reports to Excel within your scope.', 'Export Rotation Reports', 'Rotation'),
      ('rotation.audit.view', 'See rotation accounting history and adjustments.', 'View Rotation Audit History', 'Rotation'),
      ('leave.view', 'See leave and rotation requests and leave balances of employees in your scope.', 'View Employee Leave', 'Leave'),
      ('leave.review', 'Work the leave review queue: ask for information, message employees, add internal notes.', 'Review Leave and Rotation Requests', 'Leave'),
      ('leave.review_department', 'Review queue limited to your own department.', 'Review Department Leave Requests', 'Leave'),
      ('leave.transfer', 'Transfer a request to a specific Upper Management reviewer.', 'Transfer Requests to Upper Management', 'Leave'),
      ('leave.review_transferred', 'Decide leave and rotation requests transferred to you.', 'Decide Transferred Requests', 'Leave'),
      ('leave.self.respond', 'Reply to questions about your own requests.', 'Respond to Clarification Requests', 'Leave'),
      ('leave.self.request_cancellation', 'Ask to cancel or change your own approved future absence.', 'Request Cancellation of Approved Absence', 'Leave'),
      ('leave.allocate', 'Allocate leave entitlements to employees.', 'Allocate Leave Entitlement', 'Leave'),
      ('leave.opening_balance.manage', 'Record and import opening leave balances.', 'Manage Opening Leave Balances', 'Leave'),
      ('leave.adjust', 'Make audited manual adjustments to leave balances.', 'Adjust Leave Balances', 'Leave'),
      ('leave.export', 'Export leave reports to Excel within your scope.', 'Export Leave Reports', 'Leave'),
      ('leave.audit.view', 'See leave accounting and decision history.', 'View Leave Audit History', 'Leave')
    ON CONFLICT (code) DO NOTHING;

    -- Defaults. CEO: everything. HR: all management. Upper Management: decide
    -- requests transferred to them and view employee leave (the HR-stage
    -- decision moves to HR; CEO can still grant leave.approve to UM). Every
    -- login role: own leave/rotation self-service.
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON (p.code LIKE 'leave.%' OR p.code LIKE 'rotation.%')
       WHERE r.name = 'CEO' ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN (
        'rotation.assign','rotation.opening_balance.manage','rotation.export','rotation.audit.view',
        'leave.view','leave.review','leave.transfer','leave.allocate','leave.opening_balance.manage','leave.adjust','leave.export','leave.audit.view')
       WHERE r.name = 'HR' ON CONFLICT DO NOTHING;
    DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE name = 'UPPER_MANAGEMENT')
      AND permission_id = (SELECT id FROM permissions WHERE code = 'leave.approve');
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('leave.review_transferred','leave.view')
       WHERE r.name = 'UPPER_MANAGEMENT' ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN (
        'rotation.self.view','leave.self.view','leave.self.create','leave.self.cancel','leave.self.respond','leave.self.request_cancellation')
       WHERE r.name IN ('HR','UPPER_MANAGEMENT','EMPLOYEE','ADMIN','SITE_MANAGER','TEAM_LEAD','GATE_GUARD') ON CONFLICT DO NOTHING;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''ENTITLEMENT_CONFIGURATION_CHANGED'',''ENTITLEMENT_BALANCE_CHANGED'',''LEAVE_REQUEST_DECIDED'',''LEAVE_REQUEST_TRANSFERRED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED','ENTITLEMENT_CONFIGURATION_CHANGED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED','ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED',
          'ATTENDANCE_CONFIGURATION_CHANGED','ATTENDANCE_FINALIZED','ATTENDANCE_AMENDED','ATTENDANCE_CORRECTION_DECIDED')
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
  throw new Error("Entitlements are forward-only; preserve the entitlement ledger, requests and conversation history.");
}
