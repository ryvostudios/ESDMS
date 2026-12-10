export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE help_article_versions (
      article_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision > 0),
      state varchar(12) NOT NULL CHECK (state IN ('DRAFT','PUBLISHED','ARCHIVED')),
      module_id varchar(64) CHECK (module_id ~ '^[a-z][a-z0-9_]+$'),
      audience varchar(12) NOT NULL CHECK (audience IN ('ALL','EMPLOYEE','HR','IT')),
      title varchar(120) NOT NULL,
      body varchar(6000) NOT NULL,
      created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (article_id, revision)
    );
    CREATE INDEX help_article_versions_publication_idx
      ON help_article_versions (article_id, revision DESC) WHERE state <> 'DRAFT';
    ALTER TABLE public.help_article_versions ENABLE ROW LEVEL SECURITY;
  `);
}

export async function down() {
  throw new Error("Help content is forward-only. Preserve article versions and audit history.");
}
