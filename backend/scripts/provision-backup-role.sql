-- ESDMS backup identity (docs/v2/BACKUP.md §3). Run by the infrastructure
-- operator, NOT by db:release, as a role allowed to create BYPASSRLS roles:
--
-- Set ESDMS_BACKUP_PASSWORD via the approved secret store for initial creation.
-- Run psql --no-psqlrc with the authorized infrastructure login and this file.
-- Existing passwords are unaffected. Run against the ESDMS database only.
--
-- BYPASSRLS lets pg_dump see all ESDMS records within its SELECT grants.
-- The grants cover just this database's public schema and sequences.
-- Its URL (BACKUP_DATABASE_URL) belongs only to the backup worker.
\set ON_ERROR_STOP on
\set ECHO none
\set SHOW_CONTEXT never
BEGIN;

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'esdms_backup') AS backup_role_exists
\gset
\if :backup_role_exists
\else
  \getenv backup_password ESDMS_BACKUP_PASSWORD
  \if :{?backup_password}
  \else
    DO $$ BEGIN RAISE EXCEPTION 'ESDMS_BACKUP_PASSWORD is required for initial provisioning'; END $$;
  \endif
  SELECT length($1) >= 24 AS backup_password_valid
  \bind :'backup_password'
  \gset
  \if :backup_password_valid
  \else
    DO $$ BEGIN RAISE EXCEPTION 'ESDMS_BACKUP_PASSWORD must be at least 24 characters'; END $$;
  \endif
  CREATE ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS NOINHERIT PASSWORD :'backup_password';
  \unset backup_password
\endif

REVOKE pg_read_all_data FROM esdms_backup;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'esdms_backup' AND rolcanlogin AND rolbypassrls
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'esdms_backup')
  ) THEN
    RAISE EXCEPTION 'esdms_backup has unsafe role attributes or membership';
  END IF;
END $$;

REVOKE ALL ON SCHEMA public FROM esdms_backup;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM esdms_backup;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM esdms_backup;
GRANT USAGE ON SCHEMA public TO esdms_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO esdms_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO esdms_backup;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO esdms_backup', current_database()); END $$;
COMMIT;

SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'esdms_backup';
