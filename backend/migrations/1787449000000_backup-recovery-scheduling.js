export const shorthands = undefined;

// V2 Phase 8 — Backup & Recovery and durable scheduling (docs/v2/BACKUP.md,
// DECISIONS V2-ADR-015). Metadata only: backup contents never enter the
// database. Schedules are created DISABLED; nothing runs in production until
// an administrator enables it and an external scheduler is observed running.
export async function up(pgm) {
  pgm.sql(`
    -- Durable schedules for registered jobs (reminders, backups, archives).
    CREATE TABLE job_schedules (
      job varchar(60) PRIMARY KEY,
      cadence varchar(10) NOT NULL CHECK (cadence IN ('DAILY','WEEKLY','INTERVAL')),
      weekday smallint CHECK (weekday BETWEEN 0 AND 6),
      local_time varchar(5) CHECK (local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      interval_minutes integer CHECK (interval_minutes BETWEEN 5 AND 10080),
      timezone varchar(64) NOT NULL,
      enabled boolean NOT NULL DEFAULT false,
      next_due_at timestamptz,
      last_started_at timestamptz,
      last_finished_at timestamptz,
      last_status varchar(12) CHECK (last_status IN ('SUCCEEDED','FAILED','SKIPPED')),
      consecutive_failures integer NOT NULL DEFAULT 0,
      retry_at timestamptz,
      retry_slot timestamptz,
      max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
      revision integer NOT NULL DEFAULT 1,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (cadence <> 'WEEKLY' OR (weekday IS NOT NULL AND local_time IS NOT NULL)),
      CHECK (cadence <> 'DAILY' OR local_time IS NOT NULL),
      CHECK (cadence <> 'INTERVAL' OR interval_minutes IS NOT NULL)
    );
    ALTER TABLE job_runs DROP CONSTRAINT job_runs_trigger_check;
    ALTER TABLE job_runs ADD CONSTRAINT job_runs_trigger_check CHECK (trigger IN ('TIMER','CLI','HTTP','TEST','SCHEDULE'));
    -- Single-use nonces of signed scheduler requests (replay protection).
    CREATE TABLE scheduler_nonces (
      nonce varchar(128) PRIMARY KEY,
      received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE backup_settings (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 7 AND 3650),
      min_verified_points integer NOT NULL DEFAULT 2 CHECK (min_verified_points BETWEEN 1 AND 50),
      archive_reports jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(archive_reports) = 'array'),
      archive_max_confidentiality varchar(14) NOT NULL DEFAULT 'INTERNAL' CHECK (archive_max_confidentiality IN ('INTERNAL','CONFIDENTIAL','RESTRICTED')),
      notify_on_failure boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO backup_settings (singleton) VALUES (true);

    CREATE TABLE backup_destinations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      provider varchar(12) NOT NULL CHECK (provider IN ('local','dropbox','google_drive','onedrive')),
      label varchar(80) NOT NULL CHECK (length(btrim(label)) >= 1),
      folder varchar(200) NOT NULL CHECK (folder ~ '^[A-Za-z0-9 _./-]{1,200}$' AND folder !~ '\\.\\.'),
      connection_id uuid REFERENCES cloud_storage_connections(id) ON DELETE RESTRICT,
      role varchar(10) NOT NULL DEFAULT 'PRIMARY' CHECK (role IN ('PRIMARY','SECONDARY')),
      enabled boolean NOT NULL DEFAULT true,
      status varchar(14) NOT NULL DEFAULT 'CONFIGURED' CHECK (status IN ('CONFIGURED','ERROR','DISCONNECTED')),
      last_verified_at timestamptz,
      last_success_at timestamptz,
      last_error varchar(200),
      archived_at timestamptz,
      revision integer NOT NULL DEFAULT 1,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((provider = 'local') = (connection_id IS NULL))
    );

    CREATE TABLE backup_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind varchar(14) NOT NULL CHECK (kind IN ('FULL','DATABASE_ONLY','ARCHIVE')),
      trigger varchar(10) NOT NULL CHECK (trigger IN ('SCHEDULE','MANUAL','RETRY','TEST')),
      idempotency_key varchar(120) UNIQUE,
      requested_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      status varchar(20) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','UPLOADING','VERIFYING','COMPLETED','PARTIAL','FAILED','CANCELLED','VERIFICATION_FAILED')),
      stage varchar(60),
      lease_owner varchar(80),
      lease_until timestamptz,
      attempts integer NOT NULL DEFAULT 0,
      max_attempts integer NOT NULL DEFAULT 3,
      package_id uuid,
      key_ids text[] NOT NULL DEFAULT '{}',
      size_bytes bigint,
      database_bytes bigint,
      file_count integer,
      files_missing integer,
      summary jsonb,
      error varchar(300),
      verified_at timestamptz,
      verify_requested_at timestamptz,
      restore_tested_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      started_at timestamptz,
      finished_at timestamptz
    );
    CREATE INDEX backup_runs_queue ON backup_runs (status, created_at) WHERE status IN ('QUEUED','RUNNING','UPLOADING','VERIFYING');
    CREATE INDEX backup_runs_recent ON backup_runs (kind, created_at DESC);

    CREATE TABLE backup_uploads (
      run_id uuid NOT NULL REFERENCES backup_runs(id) ON DELETE RESTRICT,
      destination_id uuid NOT NULL REFERENCES backup_destinations(id) ON DELETE RESTRICT,
      status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','UPLOADING','UPLOADED','VERIFIED','FAILED','DELETED')),
      remote_ref varchar(300),
      bytes bigint,
      error varchar(200),
      uploaded_at timestamptz,
      verified_at timestamptz,
      deleted_at timestamptz,
      PRIMARY KEY (run_id, destination_id)
    );

    ALTER TABLE job_schedules ENABLE ROW LEVEL SECURITY;
    ALTER TABLE scheduler_nonces ENABLE ROW LEVEL SECURITY;
    ALTER TABLE backup_settings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE backup_destinations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE backup_runs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE backup_uploads ENABLE ROW LEVEL SECURITY;

    ALTER TABLE cloud_storage_connections DROP CONSTRAINT cloud_storage_connections_provider_check;
    ALTER TABLE cloud_storage_connections ADD CONSTRAINT cloud_storage_connections_provider_check CHECK (provider IN ('dropbox','google_drive','onedrive'));
    INSERT INTO cloud_storage_connections(provider) VALUES ('onedrive') ON CONFLICT DO NOTHING;

    -- Archive service identity: a system role with NO permissions and an
    -- inactive, password-less account. Its report permissions are explicit,
    -- audited individual grants made through Backup & Recovery.
    INSERT INTO roles (name, description, is_system, field_audience)
      VALUES ('ARCHIVE_SERVICE', 'Non-interactive identity that produces scheduled management archives. Cannot sign in.', true, 'NONE')
      ON CONFLICT DO NOTHING;
    INSERT INTO users (email, password_hash, full_name, role_id, site_id, is_active, must_change_password)
      SELECT 'archive.service@esdms.invalid', '!disabled', 'Management archive service', r.id, (SELECT id FROM sites ORDER BY created_at, id LIMIT 1), false, false
        FROM roles r WHERE r.name = 'ARCHIVE_SERVICE' AND EXISTS (SELECT 1 FROM sites)
      ON CONFLICT (email) DO NOTHING;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('backup.view', 'See backup status, destinations (no credentials), schedules and history.', 'View Backups', 'Backup & Recovery'),
      ('backup.configure', 'Change backup schedules, retention and the management archive scope.', 'Configure Backups', 'Backup & Recovery'),
      ('backup.destinations.manage', 'Add, test and remove backup destinations and connect their cloud accounts.', 'Manage Backup Destinations', 'Backup & Recovery'),
      ('backup.run', 'Start a full backup, database backup or management archive now.', 'Start Backups', 'Backup & Recovery'),
      ('backup.verify', 'Run verification on an existing backup.', 'Verify Backups', 'Backup & Recovery'),
      ('backup.retry', 'Retry a failed backup.', 'Retry Backups', 'Backup & Recovery'),
      ('backup.retention.manage', 'Preview and apply retention, including deleting old backups owned by ESDMS.', 'Manage Backup Retention', 'Backup & Recovery'),
      ('backup.archive.download', 'Download management archives (they contain company report data).', 'Download Management Archives', 'Backup & Recovery'),
      ('backup.recovery.download', 'Download encrypted recovery packages.', 'Download Recovery Packages', 'Backup & Recovery'),
      ('backup.recovery.authorize', 'Record authorization for a recovery or restore drill.', 'Authorize Recovery', 'Backup & Recovery'),
      ('backup.audit.view', 'See backup and recovery audit history.', 'View Backup Audit', 'Backup & Recovery')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('backup.view','backup.configure','backup.destinations.manage','backup.run','backup.verify','backup.retry','backup.retention.manage','backup.audit.view')
       WHERE r.name IN ('CEO','IT_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('backup.archive.download','backup.recovery.download','backup.recovery.authorize')
       WHERE r.name = 'CEO' ON CONFLICT DO NOTHING;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''BACKUP_SETTINGS_CHANGED'',''BACKUP_DESTINATION_CHANGED'',''BACKUP_REQUESTED'',''BACKUP_RETENTION_APPLIED'',''BACKUP_DOWNLOADED'',''ARCHIVE_SCOPE_CHANGED'',''JOB_SCHEDULE_CHANGED'',''RECOVERY_AUTHORIZED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED','ENTITLEMENT_CONFIGURATION_CHANGED','DASHBOARD_SETTINGS_CHANGED',
          'NOTIFICATION_DEFAULTS_CHANGED','NOTIFICATION_RETRIED','JOB_RUN_TRIGGERED','BACKUP_SETTINGS_CHANGED','BACKUP_DESTINATION_CHANGED','BACKUP_REQUESTED',
          'BACKUP_RETENTION_APPLIED','BACKUP_DOWNLOADED','ARCHIVE_SCOPE_CHANGED','JOB_SCHEDULE_CHANGED','RECOVERY_AUTHORIZED') THEN NEW.scope_site_id := NULL;
      ELSIF NEW.action IN ('CONFIGURATION_CHANGED','MODULE_STATE_CHANGED','ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED',
          'ATTENDANCE_CONFIGURATION_CHANGED','ATTENDANCE_FINALIZED','ATTENDANCE_AMENDED','ATTENDANCE_CORRECTION_DECIDED','STAFFING_THRESHOLD_CHANGED','ANNOUNCEMENT_CHANGED')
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
  throw new Error("Backup & Recovery and scheduling tables are forward-only.");
}
