#!/usr/bin/env bash
# Monthly restore drill: take the newest local daily set, verify it and restore it into a scratch Postgres. Alerts on failure.
# The live database and volume are never touched. Used by softosites-restore-test.timer; run it by hand any time.
set -uo pipefail
OPS_NAME=softosites-restore-test; export OPS_NAME
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/softosites}"
latest=""
for p in "$BACKUP_DIR"/daily/*/; do
  p="${p%/}"; p="${p##*/}"
  [[ "$p" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] && latest="$p"   # glob order is alphabetical = chronological
done
[ -n "$latest" ] || { alert "restore test FAILED: no local backup set found" "$BACKUP_DIR/daily is empty"; exit 1; }
if "$here/softosites-restore.sh" "$BACKUP_DIR/daily/$latest" --apply --to-scratch; then
  log "restore test OK with set $latest"
else
  alert "restore test FAILED for set $latest" "run deploy/ops/softosites-restore.sh $BACKUP_DIR/daily/$latest --apply --to-scratch to see why"
  exit 1
fi
