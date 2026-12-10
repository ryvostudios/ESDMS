-- ESDMS backup identity (docs/v2/BACKUP.md §3). Run by the infrastructure
-- operator, NOT by db:release, as a role allowed to create BYPASSRLS roles:
--
--   psql "$OWNER_URL" -v backup_password="$(openssl rand -hex 24)" -f scripts/provision-backup-role.sql
--
-- esdms_backup can only READ: pg_read_all_data gives SELECT on every table
-- and USAGE on every schema; BYPASSRLS lets pg_dump see every row (pg_dump
-- refuses rather than silently skipping rows hidden by row security). It
-- cannot write, own objects, create databases or roles, or log in to the API.
-- Its URL (BACKUP_DATABASE_URL) belongs only to the backup worker.
\set ON_ERROR_STOP on
SELECT set_config('esdms.backup_password', :'backup_password', false);
DO $$
DECLARE pw text := current_setting('esdms.backup_password');
BEGIN
  IF length(pw) < 24 THEN RAISE EXCEPTION 'backup_password must be at least 24 characters'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'esdms_backup') THEN
    EXECUTE format('ALTER ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT PASSWORD %L', pw);
  ELSE
    EXECUTE format('CREATE ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT PASSWORD %L', pw);
  END IF;
END $$;
SELECT set_config('esdms.backup_password', '', false);
GRANT pg_read_all_data TO esdms_backup;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO esdms_backup', current_database()); END $$;
-- Never: pg_write_all_data, ownership, or membership in esdms_runtime / the owner.
SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'esdms_backup';
