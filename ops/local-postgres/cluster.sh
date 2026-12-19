#!/bin/sh
# Isolated, SCRAM-authenticated PostgreSQL clusters for ESDMS development.
#
#   ops/local-postgres/cluster.sh <test|dev|restore> <init|start|stop|status|url>
#
# Why: the backend suite drops and recreates the cluster-wide esdms_runtime
# role and asserts that a wrong password is refused. Run against a shared
# cluster (e.g. Homebrew's, which trusts localhost), it can break other
# projects' roles and the password test cannot pass. Each cluster here is
# private to this checkout's workflow, password-authenticated, and listens
# only on localhost.
#
#   test  port 55432, database eset_test   (anchor for disposable test DBs)
#   dev   port 55433, database esdms_dev   (local app; db:release target)
#   restore port 55434, database esdms_restore (isolated disaster-recovery drills)
#
# Data and the generated owner password live outside the repository in
# ${ESDMS_PG_ROOT:-~/.esdms-pg}/<name>/ (password file mode 600).
set -eu

name=${1:-}; action=${2:-}
case "$name" in
  test) port=55432; db=eset_test ;;
  dev)  port=55433; db=esdms_dev ;;
  restore) port=55434; db=esdms_restore ;;
  *) echo "usage: $0 <test|dev|restore> <init|start|stop|status|url>" >&2; exit 2 ;;
esac
root=${ESDMS_PG_ROOT:-$HOME/.esdms-pg}/$name
data=$root/data
pwfile=$root/owner.password
log=$root/postgres.log
export PGHOST=localhost PGPORT=$port PGUSER=esdms_owner

start() { pg_ctl -D "$data" -l "$log" -w start >/dev/null; }

case "$action" in
  init)
    [ -e "$data" ] && { echo "$data already exists; refusing to re-init." >&2; exit 1; }
    umask 077; mkdir -p "$root"
    openssl rand -hex 24 > "$pwfile"
    initdb -D "$data" -U esdms_owner --auth=scram-sha-256 --pwfile="$pwfile" -E UTF8 --locale=C >/dev/null
    cat >> "$data/postgresql.conf" <<CONF
listen_addresses = 'localhost'
port = $port
unix_socket_directories = '$root'
password_encryption = 'scram-sha-256'
CONF
    start
    PGPASSWORD=$(cat "$pwfile") createdb "$db"
    echo "initialised $name cluster on localhost:$port (database $db)" ;;
  start) start ;;
  stop) pg_ctl -D "$data" -w stop >/dev/null ;;
  status) pg_ctl -D "$data" status ;;
  url) echo "postgresql://esdms_owner:$(cat "$pwfile")@localhost:$port/$db" ;;
  *) echo "unknown action: $action" >&2; exit 2 ;;
esac
