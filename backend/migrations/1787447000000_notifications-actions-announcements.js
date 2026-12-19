export const shorthands = undefined;

// V2 Phase 6 — notification center, preferences, push, job runs and
// announcements (docs/v2/NOTIFICATIONS.md, DECISIONS V2-ADR-013). The
// existing notification_outbox stays the only delivery store; it gains a
// PUSH channel and indexes for the per-user feed.
export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_channel_check;
    ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_channel_check
      CHECK (channel IN ('IN_APP','WHATSAPP','SYSTEM','PUSH'));
    CREATE INDEX notification_outbox_user_feed ON notification_outbox (recipient_user_id, created_at DESC) WHERE channel = 'IN_APP';
    CREATE INDEX notification_outbox_role_feed ON notification_outbox (recipient_role, recipient_site_id, created_at DESC) WHERE channel = 'IN_APP' AND recipient_role IS NOT NULL;

    -- Per-user read state (works for role-addressed rows too).
    CREATE TABLE notification_reads (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      outbox_id uuid NOT NULL REFERENCES notification_outbox(id) ON DELETE CASCADE,
      read_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, outbox_id)
    );

    -- Preferences can only remove deliveries; mandatory events ignore them.
    CREATE TABLE notification_preferences (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pref_key varchar(80) NOT NULL CHECK (pref_key ~ '^(category|event):[A-Z0-9_]{2,60}$'),
      channel varchar(10) NOT NULL CHECK (channel IN ('IN_APP','PUSH')),
      enabled boolean NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, pref_key, channel)
    );
    CREATE TABLE notification_defaults (
      pref_key varchar(80) NOT NULL CHECK (pref_key ~ '^(category|event):[A-Z0-9_]{2,60}$'),
      channel varchar(10) NOT NULL CHECK (channel IN ('IN_APP','PUSH')),
      enabled boolean NOT NULL,
      updated_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (pref_key, channel)
    );

    -- Browser/PWA push subscriptions, owned by one user each.
    CREATE TABLE push_subscriptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
      p256dh varchar(200) NOT NULL,
      auth varchar(100) NOT NULL,
      device_label varchar(120),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_success_at timestamptz,
      failure_count integer NOT NULL DEFAULT 0,
      revoked_at timestamptz
    );
    CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id) WHERE revoked_at IS NULL;

    -- Durable job runs for the bounded job runner (external scheduler in
    -- Phase 8). One row per job and run key (normally the company date).
    CREATE TABLE job_runs (
      job varchar(60) NOT NULL,
      run_key varchar(120) NOT NULL,
      status varchar(12) NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
      trigger varchar(12) NOT NULL CHECK (trigger IN ('TIMER','CLI','HTTP','TEST')),
      attempts integer NOT NULL DEFAULT 1,
      result jsonb,
      error varchar(300),
      started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at timestamptz,
      PRIMARY KEY (job, run_key)
    );

    CREATE TABLE announcements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      category varchar(10) NOT NULL CHECK (category IN ('COMPANY','TECHNICAL')),
      title varchar(150) NOT NULL CHECK (length(btrim(title)) >= 3),
      body text NOT NULL CHECK (length(btrim(body)) >= 1 AND length(body) <= 4000),
      priority varchar(10) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','IMPORTANT')),
      site_id uuid REFERENCES sites(id) ON DELETE RESTRICT,
      department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
      roles varchar(30)[] NOT NULL DEFAULT '{}' CHECK (cardinality(roles) <= 20),
      status varchar(10) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','ARCHIVED')),
      publish_at timestamptz,
      expires_at timestamptz,
      delivered_at timestamptz,
      revision integer NOT NULL DEFAULT 1,
      created_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      published_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (expires_at IS NULL OR publish_at IS NULL OR expires_at > publish_at),
      CHECK (status <> 'PUBLISHED' OR publish_at IS NOT NULL)
    );
    CREATE INDEX announcements_live ON announcements (status, publish_at, expires_at);

    ALTER TABLE notification_reads ENABLE ROW LEVEL SECURITY;
    ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
    ALTER TABLE notification_defaults ENABLE ROW LEVEL SECURITY;
    ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;

    INSERT INTO permissions(code, description, display_name, category) VALUES
      ('notifications.manage', 'Manage notification defaults, see delivery health and retry safe failed deliveries. Grants no access to notification content.', 'Manage Notifications', 'Notifications'),
      ('announcements.company.publish', 'Write and publish company announcements to people in your scope.', 'Publish Company Announcements', 'Notifications'),
      ('announcements.technical.publish', 'Write and publish technical and application announcements.', 'Publish Technical Announcements', 'Notifications')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('notifications.manage','announcements.technical.publish') WHERE r.name IN ('CEO','IT_MANAGER') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions(role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'announcements.company.publish' WHERE r.name IN ('CEO','HR','UPPER_MANAGEMENT') ON CONFLICT DO NOTHING;

    DO $$ DECLARE old_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO old_check FROM pg_constraint
       WHERE conrelid='governance_audit_log'::regclass AND conname='governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(old_check from 7) || ' OR action IN (''NOTIFICATION_DEFAULTS_CHANGED'',''NOTIFICATION_RETRIED'',''ANNOUNCEMENT_CHANGED'',''JOB_RUN_TRIGGERED''))';
    END $$;

    CREATE OR REPLACE FUNCTION cms_audit_scope_snapshot() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF NEW.action IN ('CMS_SETTING_CHANGED','PERMISSION_METADATA_CHANGED','ENTITLEMENT_CONFIGURATION_CHANGED','DASHBOARD_SETTINGS_CHANGED',
          'NOTIFICATION_DEFAULTS_CHANGED','NOTIFICATION_RETRIED','JOB_RUN_TRIGGERED') THEN NEW.scope_site_id := NULL;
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
  throw new Error("Notification center, preferences, push and announcements are forward-only.");
}
