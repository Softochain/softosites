#!/usr/bin/env bash
# SoftoSites backup: Postgres dump + app data (uploaded files and the generated secret) -> local rotation -> Google Drive.
#   softosites-backup.sh              run now (cron / systemd timer: nightly)
#   DRY_RUN=1 softosites-backup.sh    show what would happen, change nothing
# Layout:  $BACKUP_DIR/daily/<UTC timestamp>/{db.dump,data.tar.gz,[shopnex.env],SHA256SUMS,MANIFEST}
#          $BACKUP_DIR/weekly/<timestamp>/  copy of the Sunday's daily set
# Retention: KEEP_DAILY (7) daily sets and KEEP_WEEKLY (4) weekly sets, locally and (because the remote is synced) on Drive.
# Config: environment, see ops.env.example. Any failure sends an alert and exits non-zero.
set -euo pipefail
OPS_NAME=softosites-backup; export OPS_NAME
# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/softosites}"
KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
WEEKLY_DOW="${WEEKLY_DOW:-7}"           # date +%u: 7 = Sunday
PG_CONTAINER="${PG_CONTAINER:-}"
DATABASE_URL="${DATABASE_URL:-}"
DATA_VOLUME="${DATA_VOLUME:-}"
DATA_DIR="${DATA_DIR:-}"
BACKUP_INCLUDE_ENV="${BACKUP_INCLUDE_ENV:-0}"
ENV_FILE="${ENV_FILE:-/etc/softosites/shopnex.env}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"      # empty = local rotation only
RCLONE_PATH="${RCLONE_PATH:-softosites-backups}"
RCLONE_BIN="${RCLONE_BIN:-rclone}"
STATE_DIR="${STATE_DIR:-/var/lib/softosites-ops}"

# on_fail <exit code>: alert and exit with the failing status (the code is passed in because a trap command list would reset $?)
on_fail() { local rc="${1:-1}"; trap - ERR; alert "backup FAILED (exit $rc)" "see: journalctl -u softosites-backup  (or the cron log) on $HOST_LABEL"; exit "$rc"; }
trap 'on_fail $?' ERR

[[ "$KEEP_DAILY" =~ ^[1-9][0-9]*$ && "$KEEP_WEEKLY" =~ ^[0-9]+$ ]] || die "KEEP_DAILY must be >=1 and KEEP_WEEKLY >=0"
[ -n "$PG_CONTAINER$DATABASE_URL" ] || die "set PG_CONTAINER or DATABASE_URL"
[ -n "$DATA_VOLUME$DATA_DIR" ] || die "set DATA_VOLUME or DATA_DIR"
need tar; need gzip; need sha256sum

# list_sets <dir>: names of the timestamped set directories in <dir>, one per line
list_sets() {
  local p
  for p in "$1"/*/; do
    [ -d "$p" ] || continue
    p="${p%/}"; p="${p##*/}"
    [[ "$p" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] && printf '%s\n' "$p"
  done
  return 0
}

# prune <dir> <keep>: delete all but the newest <keep> subdirectories (names are sortable UTC timestamps)
prune() {
  local dir="$1" keep="$2" n=0 d
  [ -d "$dir" ] || return 0
  while IFS= read -r d; do
    n=$((n + 1))
    if [ "$n" -gt "$keep" ]; then
      if is_dry; then log "dry-run: would delete $dir/$d"; else rm -rf -- "${dir:?}/$d"; log "pruned $dir/$d"; fi
    fi
  done < <(list_sets "$dir" | sort -r)
}

dump_db() {
  if [ -n "$PG_CONTAINER" ]; then
    # credentials stay inside the container's own environment, never on a command line
    "$(engine)" exec "$PG_CONTAINER" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner'
  else
    need pg_dump
    pg_dump --dbname="$DATABASE_URL" -Fc --no-owner
  fi
}

dump_data() {
  if [ -n "$DATA_VOLUME" ]; then
    local e; e="$(engine)"
    if [ "$e" = podman ]; then
      podman volume export "$DATA_VOLUME" | gzip -c
    else
      docker run --rm -v "$DATA_VOLUME:/data:ro" alpine tar -C /data -cf - . | gzip -c
    fi
  else
    [ -d "$DATA_DIR" ] || die "DATA_DIR does not exist: $DATA_DIR"
    tar -C "$DATA_DIR" -cf - . | gzip -c
  fi
}

ts="$(date -u +%Y%m%dT%H%M%SZ)"
set_dir="$BACKUP_DIR/daily/$ts"

if is_dry; then
  log "dry-run: would create $set_dir with db.dump (${PG_CONTAINER:+container $PG_CONTAINER}${DATABASE_URL:+url}) and data.tar.gz (${DATA_VOLUME:+volume $DATA_VOLUME}${DATA_DIR:+dir $DATA_DIR})"
  if [ "$(date -u +%u)" = "$WEEKLY_DOW" ]; then log "dry-run: today is the weekly day: would copy the set to weekly/"; fi
  prune "$BACKUP_DIR/daily" "$((KEEP_DAILY))"
  prune "$BACKUP_DIR/weekly" "$KEEP_WEEKLY"
  if [ -n "$RCLONE_REMOTE" ]; then log "dry-run: would run: $RCLONE_BIN sync $BACKUP_DIR $RCLONE_REMOTE:$RCLONE_PATH"; else log "dry-run: RCLONE_REMOTE empty: local only"; fi
  exit 0
fi

mkdir -p "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly" "$STATE_DIR"
chmod 700 "$BACKUP_DIR"
# Lock without flock (portable): an atomic mkdir, with the owner's pid so a crashed run does not block forever
lock="$BACKUP_DIR/.lock.d"
if ! mkdir "$lock" 2>/dev/null; then
  owner="$(cat "$lock/pid" 2>/dev/null || true)"
  if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then die "another backup is running (pid $owner)"; fi
  log "removing stale lock (pid ${owner:-unknown})"; rm -rf "$lock"; mkdir "$lock" || die "cannot take the lock"
fi
echo $$ > "$lock/pid"
trap 'rm -rf "$lock"' EXIT

tmp="$BACKUP_DIR/daily/.tmp-$ts"
rm -rf "$tmp"; mkdir -p "$tmp"
trap 'rc=$?; rm -rf "$tmp" "$lock"; on_fail "$rc"' ERR

log "dumping database"
(umask 077; dump_db > "$tmp/db.dump")
# A custom-format dump starts with "PGDMP"; anything else (an error text, an empty file) is a failed dump
[ -s "$tmp/db.dump" ] && [ "$(head -c 5 "$tmp/db.dump")" = "PGDMP" ] || die "database dump is empty or not a pg_dump archive"

log "archiving app data"
(umask 077; dump_data > "$tmp/data.tar.gz")
gzip -t "$tmp/data.tar.gz" || die "data archive is corrupt"
[ -s "$tmp/data.tar.gz" ] || die "data archive is empty"

if [ "$BACKUP_INCLUDE_ENV" = "1" ]; then
  [ -f "$ENV_FILE" ] || die "BACKUP_INCLUDE_ENV=1 but $ENV_FILE does not exist"
  (umask 077; cp "$ENV_FILE" "$tmp/shopnex.env")
fi

{
  echo "timestamp=$ts"
  echo "host=$HOST_LABEL"
  echo "db_bytes=$(wc -c < "$tmp/db.dump")"
  echo "data_bytes=$(wc -c < "$tmp/data.tar.gz")"
  echo "env_included=$BACKUP_INCLUDE_ENV"
} > "$tmp/MANIFEST"
(cd "$tmp" && sha256sum -- * > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
mv "$tmp" "$set_dir"
trap 'on_fail $?' ERR
chmod -R go-rwx "$set_dir"
log "created $set_dir ($(du -sh "$set_dir" | cut -f1))"

if [ "$(date -u +%u)" = "$WEEKLY_DOW" ] && [ "$KEEP_WEEKLY" -gt 0 ]; then
  cp -a "$set_dir" "$BACKUP_DIR/weekly/$ts"
  log "weekly copy kept"
fi
prune "$BACKUP_DIR/daily" "$KEEP_DAILY"
prune "$BACKUP_DIR/weekly" "$KEEP_WEEKLY"

if [ -n "$RCLONE_REMOTE" ]; then
  need "$RCLONE_BIN"
  log "syncing to $RCLONE_REMOTE:$RCLONE_PATH"
  # sync mirrors the local rotation, so Drive keeps exactly the same 7 daily + 4 weekly sets. Never sync an empty tree.
  [ -n "$(ls -A "$BACKUP_DIR/daily")" ] || die "refusing to sync: no daily sets locally"
  "$RCLONE_BIN" sync "$BACKUP_DIR" "$RCLONE_REMOTE:$RCLONE_PATH" --exclude ".lock.d/**" --exclude ".tmp-*/**" --checksum --retries 3 --low-level-retries 5
  log "drive sync done"
else
  log "RCLONE_REMOTE not set: kept locally only"
fi

# the healthcheck reads this to alert when backups silently stop
date -u +%s > "$STATE_DIR/last-backup-ok"
log "backup OK ($ts)"
