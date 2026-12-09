export const shorthands = undefined;

// V2 Phase 3 — Attendance (docs/v2/ATTENDANCE.md, DECISIONS V2-ADR-010).
// Nobody is enrolled and no attendance is created by this migration: HR
// enrolls eligible on-site employees explicitly. All policy values that the
// company hasn't confirmed default to "not configured" (NULL / off).
export async function up(pgm) {
  pgm.sql(`
    -- Company default (site_id NULL) and optional per-site override.
    CREATE TABLE attendance_policies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      half_day_enabled boolean NOT NULL DEFAULT false,
      -- Days after the attendance date during which finalized records may be
      -- corrected. NULL = not configured: no time limit, but every change to
      -- finalized attendance still goes through the audited amendment path.
      correction_window_days integer CHECK (correction_window_days BETWEEN 0 AND 366),
      notify_on_finalize boolean NOT NULL DEFAULT false,
      notify_missing_submission boolean NOT NULL DEFAULT false,
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX attendance_policies_company_key ON attendance_policies ((true)) WHERE site_id IS NULL;
    CREATE UNIQUE INDEX attendance_policies_site_key ON attendance_policies (site_id) WHERE site_id IS NOT NULL;
    INSERT INTO attendance_policies (site_id) VALUES (NULL);

    -- Status catalogue. Reports and future entitlement rules use the stable
    -- CATEGORY, never the display label. Credit is informational until the
    -- company confirms how attendance counts (OPEN_DECISIONS P-01/P-02).
    CREATE TABLE attendance_statuses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code varchar(40) NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
      label varchar(80) NOT NULL CHECK (length(btrim(label)) >= 2),
      category varchar(20) NOT NULL CHECK (category IN ('PRESENT','ABSENT','ROTATION','LEAVE','OFF_DUTY','PUBLIC_HOLIDAY','HALF_DAY','OTHER')),
      credit numeric(3,2) NOT NULL DEFAULT 0 CHECK (credit >= 0 AND credit <= 1),
      short_code varchar(4) NOT NULL CHECK (short_code ~ '^[A-Z0-9]{1,4}$'),
      leave_type_id uuid REFERENCES leave_types(id) ON DELETE RESTRICT,
      is_core boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true,
      sort_order integer NOT NULL DEFAULT 100,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (leave_type_id IS NULL OR category = 'LEAVE'),
      CHECK (category <> 'HALF_DAY' OR credit = 0.5)
    );
    INSERT INTO attendance_statuses (code, label, category, credit, short_code, is_core, sort_order) VALUES
      ('PRESENT', 'Present', 'PRESENT', 1, 'P', true, 10),
      ('ABSENT', 'Absent', 'ABSENT', 0, 'A', true, 20),
      ('APPROVED_LEAVE', 'Approved Leave', 'LEAVE', 0, 'L', true, 30),
      ('ON_ROTATION', 'On Rotation', 'ROTATION', 0, 'R', true, 40),
      ('OFF_DUTY', 'Off Duty', 'OFF_DUTY', 0, 'O', true, 50),
      ('PUBLIC_HOLIDAY', 'Public Holiday', 'PUBLIC_HOLIDAY', 0, 'H', true, 60),
      ('HALF_DAY', 'Half Day', 'HALF_DAY', 0.5, 'HD', true, 70);

    -- Who takes part in on-site attendance, and when. Non-overlap per
    -- employee is enforced by the service under an employee row lock.
    CREATE TABLE attendance_eligibility (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      effective_from date NOT NULL,
      effective_to date,
      reason varchar(300) NOT NULL CHECK (length(btrim(reason)) >= 3),
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      ended_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (effective_to IS NULL OR effective_to >= effective_from)
    );
    CREATE INDEX attendance_eligibility_employee ON attendance_eligibility(employee_id, effective_from);

    CREATE TABLE public_holidays (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      holiday_date date NOT NULL,
      name varchar(120) NOT NULL CHECK (length(btrim(name)) >= 2),
      site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      is_active boolean NOT NULL DEFAULT true,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX public_holidays_company_key ON public_holidays(holiday_date) WHERE site_id IS NULL AND is_active;
    CREATE UNIQUE INDEX public_holidays_site_key ON public_holidays(holiday_date, site_id) WHERE site_id IS NOT NULL AND is_active;

    -- One attendance sheet per site per local calendar date.
    CREATE TABLE attendance_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
      attendance_date date NOT NULL,
      status varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','FINALIZED')),
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      finalized_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      finalized_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (site_id, attendance_date),
      CHECK ((status = 'FINALIZED') = (finalized_at IS NOT NULL))
    );

    -- One record per employee per date, whatever the site: a transfer day
    -- can't produce two records. status_id NULL = unmarked.
    CREATE TABLE attendance_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id uuid NOT NULL REFERENCES attendance_sessions(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      attendance_date date NOT NULL,
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
      department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
      status_id uuid REFERENCES attendance_statuses(id) ON DELETE RESTRICT,
      remarks varchar(300),
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      marked_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      marked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (employee_id, attendance_date)
    );
    CREATE INDEX attendance_records_session ON attendance_records(session_id);
    CREATE INDEX attendance_records_site_date ON attendance_records(site_id, attendance_date);

    CREATE TABLE attendance_correction_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      record_id uuid NOT NULL REFERENCES attendance_records(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      requested_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      current_status_id uuid REFERENCES attendance_statuses(id) ON DELETE RESTRICT,
      requested_status_id uuid NOT NULL REFERENCES attendance_statuses(id) ON DELETE RESTRICT,
      explanation varchar(1000) NOT NULL CHECK (length(btrim(explanation)) >= 3),
      evidence_note varchar(500),
      status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','WITHDRAWN')),
      reviewed_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      review_remarks varchar(500),
      decided_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((status = 'PENDING') = (decided_at IS NULL)),
      CHECK (reviewed_by_user_id IS DISTINCT FROM requested_by_user_id)
    );
    CREATE UNIQUE INDEX attendance_corrections_one_pending ON attendance_correction_requests(record_id) WHERE status = 'PENDING';

    -- Append-only history of every change to finalized attendance; the
    -- original status is always recoverable.
    CREATE TABLE attendance_amendments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      record_id uuid NOT NULL REFERENCES attendance_records(id) ON DELETE RESTRICT,
      from_status_id uuid REFERENCES attendance_statuses(id) ON DELETE RESTRICT,
      to_status_id uuid NOT NULL REFERENCES attendance_statuses(id) ON DELETE RESTRICT,
      from_remarks varchar(300),
      to_remarks varchar(300),
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 3),
      correction_request_id uuid REFERENCES attendance_correction_requests(id) ON DELETE RESTRICT,
      amended_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX attendance_amendments_record ON attendance_amendments(record_id, created_at);

    -- The documented feed Rotation (Phase 4) consumes: one event per
    -- finalized record version. Idempotent by (record, revision). No
    -- sequence: the runtime role has no sequence privileges by design, so
    -- consumers read by (created_at, id) with an overlap window.
    CREATE TABLE attendance_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      record_id uuid NOT NULL REFERENCES attendance_records(id) ON DELETE RESTRICT,
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
      attendance_date date NOT NULL,
      record_revision integer NOT NULL,
      event_type varchar(12) NOT NULL CHECK (event_type IN ('FINALIZED','AMENDED')),
      category varchar(20),
      credit numeric(3,2),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (record_id, record_revision)
    );
    CREATE INDEX attendance_events_feed ON attendance_events(created_at, id);

    CREATE FUNCTION attendance_append_only() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public, pg_temp AS $fn$
    BEGIN
      RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
    END $fn$;
    REVOKE ALL ON FUNCTION attendance_append_only() FROM PUBLIC;
    CREATE TRIGGER attendance_amendments_append_only BEFORE UPDATE OR DELETE ON attendance_amendments
      FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
    CREATE TRIGGER attendance_events_append_only BEFORE UPDATE OR DELETE ON attendance_events
      FOR EACH ROW EXECUTE FUNCTION attendance_append_only();

    ALTER TABLE attendance_policies ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_statuses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_eligibility ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public_holidays ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_sessions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_correction_requests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_amendments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance_events ENABLE ROW LEVEL SECURITY;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('attendance.self.view', 'See your own attendance calendar and history.', 'View My Attendance', 'Attendance'),
      ('attendance.self.correct', 'Ask for a correction of your own finalized attendance.', 'Request Attendance Corrections', 'Attendance'),
      ('attendance.view_department', 'See attendance for your own department.', 'View Department Attendance', 'Attendance'),
      ('attendance.view_site', 'See attendance for your assigned site.', 'View Site Attendance', 'Attendance'),
      ('attendance.view_all', 'See attendance for every site.', 'View Company-wide Attendance', 'Attendance'),
      ('attendance.mark', 'Mark daily attendance and save drafts for your site.', 'Mark Daily Attendance', 'Attendance'),
      ('attendance.finalize', 'Finalize a day''s attendance for your site.', 'Finalize Attendance', 'Attendance'),
      ('attendance.correct', 'Amend finalized attendance directly, with a reason.', 'Correct Historical Attendance', 'Attendance'),
      ('attendance.corrections.review', 'Approve or reject employees'' attendance correction requests.', 'Review Attendance Corrections', 'Attendance'),
      ('attendance.eligibility.manage', 'Choose which employees take part in on-site attendance, and from when.', 'Configure Attendance Eligibility', 'Attendance'),
      ('attendance.policy.manage', 'Manage attendance policy, statuses and public holidays.', 'Manage Attendance Policies', 'Attendance'),
      ('attendance.export', 'Export attendance reports to Excel within your scope.', 'Export Attendance Reports', 'Attendance'),
      ('attendance.audit.view', 'See attendance amendment and correction history.', 'View Attendance Audit History', 'Attendance');

    -- Defaults (no unrelated authority is widened):
    --   CEO: everything. HR: policies, eligibility, corrections, site view,
    --   exports, audit. Upper Management: site view only. Everyone with a
    --   login: own attendance. Marking/finalizing come from the Admin Lead
    --   template or explicit grants.
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code LIKE 'attendance.%' WHERE r.name = 'CEO';
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN (
        'attendance.view_site','attendance.correct','attendance.corrections.review','attendance.eligibility.manage',
        'attendance.policy.manage','attendance.export','attendance.audit.view') WHERE r.name = 'HR';
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'attendance.view_site' WHERE r.name = 'UPPER_MANAGEMENT';
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('attendance.self.view','attendance.self.correct')
       WHERE r.name IN ('HR','UPPER_MANAGEMENT','EMPLOYEE','ADMIN','SITE_MANAGER','TEAM_LEAD','GATE_GUARD');

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''ATTENDANCE_CONFIGURATION_CHANGED'',''ATTENDANCE_ELIGIBILITY_CHANGED'',''ATTENDANCE_FINALIZED'',''ATTENDANCE_AMENDED'',''ATTENDANCE_CORRECTION_DECIDED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED') THEN NEW.scope_site_id := NULL;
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
  throw new Error("Attendance is forward-only; preserve attendance records, amendments and audit history.");
}
