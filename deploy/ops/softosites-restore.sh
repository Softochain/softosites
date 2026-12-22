#!/usr/bin/env bash
# SoftoSites restore. Default is a SAFE DRY RUN that verifies checksums and lists what would be restored.
#   softosites-restore.sh --list                         list local sets (and Drive, when RCLONE_REMOTE is set)
#   softosites-restore.sh --fetch <daily|weekly>/<ts>    download a set from Drive into BACKUP_DIR first
#   softosites-restore.sh <set-dir> --verify             checksums + dump header + archive test, changes nothing
#   softosites-restore.sh <set-dir> --apply              restore the database and the data volume/dir (stops the app first)
#   softosites-restore.sh <set-dir> --apply --to-scratch restore into a throw-away Postgres container only (restore test)
# --apply on the live database needs CONFIRM=<ts of the set>, e.g. CONFIRM=20261222T020000Z.
# The restore test (monthly) uses --to-scratch: it never touches the live database or volume.
set -euo pipefail
OPS_NAME=softosites-restore; export OPS_NAME
# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/softosites}"
PG_CONTAINER="${PG_CONTAINER:-}"
DATABASE_URL="${DATABASE_URL:-}"
DATA_VOLUME="${DATA_VOLUME:-}"
DATA_DIR="${DATA_DIR:-}"
APP_CONTAINER="${APP_CONTAINER:-softosites}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
RCLONE_PATH="${RCLONE_PATH:-softosites-backups}"
RCLONE_BIN="${RCLONE_BIN:-rclone}"
SCRATCH_IMAGE="${SCRATCH_IMAGE:-docker.io/library/postgres:17}"

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
[ $# -ge 1 ] || usage

case "$1" in
  --list)
    echo "== local =="; ls -1 "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly" 2>/dev/null || true
    if [ -n "$RCLONE_REMOTE" ]; then echo "== drive =="; "$RCLONE_BIN" lsf --dirs-only -R "$RCLONE_REMOTE:$RCLONE_PATH" | grep -E '^(daily|weekly)/[0-9]{8}T[0-9]{6}Z/$' || true; fi
    exit 0 ;;
  --fetch)
    [ -n "${2:-}" ] && [ -n "$RCLONE_REMOTE" ] || die "usage: --fetch <daily|weekly>/<ts> with RCLONE_REMOTE set"
    [[ "$2" =~ ^(daily|weekly)/[0-9]{8}T[0-9]{6}Z$ ]] || die "set name must look like daily/20261222T020000Z"
    mkdir -p "$BACKUP_DIR/$2"
    "$RCLONE_BIN" copy "$RCLONE_REMOTE:$RCLONE_PATH/$2" "$BACKUP_DIR/$2" --checksum
    log "fetched to $BACKUP_DIR/$2"; exit 0 ;;
  -*) usage ;;
esac

set_dir="${1%/}"; shift
mode=verify; scratch=0
for a in "$@"; do case "$a" in --verify) mode=verify ;; --apply) mode=apply ;; --to-scratch) scratch=1 ;; *) usage ;; esac; done
[ -d "$set_dir" ] || die "not a directory: $set_dir"
ts="$(basename "$set_dir")"
[[ "$ts" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "set directory must be named like 20261222T020000Z"

log "verifying $set_dir"
(cd "$set_dir" && sha256sum -c SHA256SUMS) >&2 || die "checksum mismatch: do not restore this set"
[ "$(head -c 5 "$set_dir/db.dump")" = "PGDMP" ] || die "db.dump is not a pg_dump archive"
gzip -t "$set_dir/data.tar.gz" || die "data.tar.gz is corrupt"
log "data archive contents (first 15):"; tar -tzf "$set_dir/data.tar.gz" 2>/dev/null | head -15 >&2 || true
[ "$mode" = verify ] && { log "verify OK (nothing changed)"; exit 0; }

e="$(engine)"

if [ "$scratch" = 1 ]; then
  # Restore test: a throw-away Postgres, the set's dump restored into it, a sanity query, then removed.
  name="softosites-restore-test-$$"
  need "$e"
  # shellcheck disable=SC2329  # run by the EXIT trap below
  cleanup() { "$e" rm -f "$name" >/dev/null 2>&1 || true; }
  trap cleanup EXIT
  "$e" run -d --name "$name" -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=restoretest "$SCRATCH_IMAGE" >/dev/null
  for _ in $(seq 1 60); do "$e" exec "$name" pg_isready -U postgres -d restoretest >/dev/null 2>&1 && break; sleep 1; done
  "$e" exec "$name" pg_isready -U postgres -d restoretest >/dev/null 2>&1 || die "scratch database did not start"
  # the server accepts connections twice during init; wait for the second start
  sleep 3
  "$e" exec -i "$name" pg_restore -U postgres -d restoretest --no-owner --exit-on-error < "$set_dir/db.dump" || die "pg_restore into scratch failed"
  tables="$("$e" exec "$name" psql -U postgres -d restoretest -Atc "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")"
  [ "${tables:-0}" -gt 0 ] || die "restored database has no tables"
  log "scratch restore OK: $tables tables restored from $ts"
  exit 0
fi

# Live restore: destructive, so it needs the set's timestamp as explicit confirmation
[ "${CONFIRM:-}" = "$ts" ] || die "this overwrites the LIVE database and data. Re-run with CONFIRM=$ts to proceed"
[ -n "$PG_CONTAINER$DATABASE_URL" ] || die "set PG_CONTAINER or DATABASE_URL"
[ -n "$DATA_VOLUME$DATA_DIR" ] || die "set DATA_VOLUME or DATA_DIR"
if is_dry; then log "dry-run: would stop $APP_CONTAINER, restore db.dump (clean) and data.tar.gz, start $APP_CONTAINER"; exit 0; fi

log "stopping $APP_CONTAINER"
"$e" stop "$APP_CONTAINER" >/dev/null 2>&1 || log "app container was not running"
if [ -n "$PG_CONTAINER" ]; then
  "$e" exec -i "$PG_CONTAINER" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --exit-on-error' < "$set_dir/db.dump"
else
  need pg_restore
  pg_restore --dbname="$DATABASE_URL" --clean --if-exists --no-owner --exit-on-error < "$set_dir/db.dump"
fi
log "database restored"
if [ -n "$DATA_VOLUME" ]; then
  "$e" volume rm -f "$DATA_VOLUME" >/dev/null 2>&1 || true
  "$e" volume create "$DATA_VOLUME" >/dev/null
  if [ "$e" = podman ]; then gzip -dc "$set_dir/data.tar.gz" | podman volume import "$DATA_VOLUME" -; else
    gzip -dc "$set_dir/data.tar.gz" | docker run --rm -i -v "$DATA_VOLUME:/data" alpine tar -C /data -xf -; fi
else
  mkdir -p "$DATA_DIR"; tar -C "$DATA_DIR" -xzf "$set_dir/data.tar.gz"
fi
log "data restored"
"$e" start "$APP_CONTAINER" >/dev/null && log "started $APP_CONTAINER; check: deploy/ops/softosites-healthcheck.sh"
