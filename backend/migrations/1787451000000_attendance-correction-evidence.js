export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE attendance_correction_attachments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      correction_id uuid NOT NULL REFERENCES attendance_correction_requests(id),
      uploaded_by_user_id uuid NOT NULL REFERENCES users(id),
      mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png')),
      original_filename varchar(120) NOT NULL,
      storage_key text NOT NULL UNIQUE,
      checksum_sha256 varchar(64) NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
      size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
      created_at timestamptz NOT NULL DEFAULT now(),
      removed_at timestamptz
    );
    CREATE INDEX attendance_correction_attachments_correction_idx
      ON attendance_correction_attachments (correction_id, created_at, id);
    ALTER TABLE public.attendance_correction_attachments ENABLE ROW LEVEL SECURITY;

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action IN (''ATTENDANCE_EVIDENCE_ADDED'',''ATTENDANCE_EVIDENCE_REMOVED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED','ENTITLEMENT_CONFIGURATION_CHANGED','DASHBOARD_SETTINGS_CHANGED',
          'NOTIFICATION_DEFAULTS_CHANGED','NOTIFICATION_RETRIED','JOB_RUN_TRIGGERED','BACKUP_SETTINGS_CHANGED','BACKUP_DESTINATION_CHANGED','BACKUP_REQUESTED',
          'BACKUP_RETENTION_APPLIED','BACKUP_DOWNLOADED','ARCHIVE_SCOPE_CHANGED','JOB_SCHEDULE_CHANGED','RECOVERY_AUTHORIZED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED','ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED',
          'ATTENDANCE_CONFIGURATION_CHANGED','ATTENDANCE_FINALIZED','ATTENDANCE_AMENDED','ATTENDANCE_CORRECTION_DECIDED','STAFFING_THRESHOLD_CHANGED',
          'ANNOUNCEMENT_CHANGED','ATTENDANCE_EVIDENCE_ADDED','ATTENDANCE_EVIDENCE_REMOVED')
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
  throw new Error("Attendance correction evidence is forward-only. Preserve the records and storage references.");
}
