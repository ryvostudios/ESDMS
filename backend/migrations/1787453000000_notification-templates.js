export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE notification_template_versions (
      event_type varchar(64) NOT NULL CHECK (event_type ~ '^[A-Z][A-Z0-9_]+$'),
      revision integer NOT NULL CHECK (revision > 0),
      title varchar(160),
      summary varchar(240),
      created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (event_type, revision)
    );
    CREATE INDEX notification_template_versions_effective_idx
      ON notification_template_versions (event_type, created_at DESC, revision DESC);
    ALTER TABLE public.notification_template_versions ENABLE ROW LEVEL SECURITY;
  `);
}

export async function down() {
  throw new Error("Notification templates are forward-only. Preserve message versions and audit history.");
}
