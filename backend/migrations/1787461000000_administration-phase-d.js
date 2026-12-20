// D-SET V2.1 Phase D: business record corrections and account administration.
export const shorthands = undefined;

const AUDIT_ACTIONS = ["USER_DETAILS_CHANGED", "NOTIFICATION_VOIDED", "ASSIGNMENT_CORRECTED", "TRANSFER_REVERSED", "ATTENDANCE_REOPENED"];

export async function up(pgm) {
  pgm.sql(`
    -- Security monitoring: dormant-account detection (set on each successful sign-in).
    ALTER TABLE users ADD COLUMN last_sign_in_at timestamptz;

    -- Receipt rejection: a receipt not yet confirmed can be voided by the
    -- confirming department; its quantity becomes receivable again.
    ALTER TABLE material_receipts
      ADD COLUMN voided_at timestamptz,
      ADD COLUMN voided_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      ADD COLUMN void_reason varchar(500);
    ALTER TABLE material_receipts DROP CONSTRAINT material_receipts_status_check;
    ALTER TABLE material_receipts ADD CONSTRAINT material_receipts_status_check
      CHECK (status IN ('AWAITING_HANDOVER','PENDING_CONFIRMATION','COMPLETED','VOIDED'));
    ALTER TABLE material_receipts ADD CONSTRAINT material_receipts_void_check CHECK (
      (status = 'VOIDED') = (voided_at IS NOT NULL)
      AND (voided_at IS NULL OR (voided_by_user_id IS NOT NULL AND length(btrim(void_reason)) >= 5)));
    ALTER TABLE material_receipts DROP CONSTRAINT material_receipts_custody_check;
    ALTER TABLE material_receipts ADD CONSTRAINT material_receipts_custody_check CHECK (
      status = 'VOIDED'
      OR (receipt_type = 'DEPARTMENT' AND status <> 'AWAITING_HANDOVER' AND handover_to_user_id IS NULL AND handover_at IS NULL)
      OR (receipt_type = 'ADMIN_FALLBACK' AND (
           (status = 'AWAITING_HANDOVER' AND handover_to_user_id IS NULL AND handover_at IS NULL)
           OR (status <> 'AWAITING_HANDOVER' AND handover_to_user_id IS NOT NULL AND handover_at IS NOT NULL))));
    -- The over-receipt guard ignores voided receipts (same lock and rule).
    CREATE OR REPLACE FUNCTION material_receipt_lines_guard()
    RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $function$
    DECLARE
      dc_line_quantity numeric;
      already_accounted numeric;
    BEGIN
      SELECT quantity INTO dc_line_quantity FROM public.delivery_challan_lines WHERE id = NEW.dc_line_id FOR UPDATE;
      SELECT COALESCE(SUM(l.received_quantity + l.discrepancy_quantity), 0) INTO already_accounted
        FROM public.material_receipt_lines l JOIN public.material_receipts r ON r.id = l.receipt_id
       WHERE l.dc_line_id = NEW.dc_line_id AND l.id <> NEW.id AND r.status <> 'VOIDED';
      IF already_accounted + NEW.received_quantity + NEW.discrepancy_quantity > dc_line_quantity THEN
        RAISE EXCEPTION 'receipt exceeds the unresolved delivery challan quantity for this line';
      END IF;
      RETURN NEW;
    END;
    $function$;
    REVOKE ALL ON FUNCTION material_receipt_lines_guard() FROM PUBLIC;

    DO $pal$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'procurement_audit_log'::regclass AND conname = 'procurement_audit_log_action_check';
      ALTER TABLE procurement_audit_log DROP CONSTRAINT procurement_audit_log_action_check;
      EXECUTE 'ALTER TABLE procurement_audit_log ADD CONSTRAINT procurement_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action = ''RECEIPT_VOIDED'')';
    END $pal$;

    -- Attendance reopen: a finalized day returns to draft; consumers are told.
    ALTER TABLE attendance_events DROP CONSTRAINT IF EXISTS attendance_events_event_type_check;
    ALTER TABLE attendance_events ADD CONSTRAINT attendance_events_event_type_check CHECK (event_type IN ('FINALIZED','AMENDED','REOPENED'));
    INSERT INTO permissions (code, description, display_name, category) VALUES
      ('attendance.reopen', 'Reopen a finalized attendance day for correction, with a reason; it must be finalized again.', 'Reopen Attendance Days', 'Attendance')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'attendance.reopen' WHERE r.name = 'CEO' ON CONFLICT DO NOTHING;

    -- Audit visibility: company-wide actions carry no site; attendance actions
    -- carry the attendance site. Extends the lists in cms_audit_scope_snapshot
    -- (last defined in 1787451000000) and fails if they are not found.
    DO $scope$ DECLARE def text; BEGIN
      SELECT pg_get_functiondef('cms_audit_scope_snapshot'::regproc) INTO def;
      IF position('''RECOVERY_AUTHORIZED'')' IN def) = 0 OR position('''ATTENDANCE_EVIDENCE_REMOVED'')' IN def) = 0 THEN
        RAISE EXCEPTION 'cms_audit_scope_snapshot has an unexpected shape';
      END IF;
      def := replace(def, '''RECOVERY_AUTHORIZED'')', '''RECOVERY_AUTHORIZED'',''NOTIFICATION_VOIDED'',''BUSINESS_OPTION_CHANGED'')');
      def := replace(def, '''ATTENDANCE_EVIDENCE_REMOVED'')', '''ATTENDANCE_EVIDENCE_REMOVED'',''ATTENDANCE_REOPENED'')');
      EXECUTE def;
    END $scope$;

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action IN (${AUDIT_ACTIONS.map((a) => `''${a}''`).join(",")}))';
    END $$;
  `);
}

export async function down() {
  throw new Error("Administration Phase D is forward-only.");
}
