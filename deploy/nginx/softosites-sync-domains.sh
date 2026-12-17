#!/usr/bin/env bash
# Make nginx serve exactly the verified customer domains ShopNex lists. Run by a systemd timer every minute.
# This is how "domain verified" and "domain removed" events reach the host: ShopNex runs in a container and cannot
# run host commands, so the host pulls the list (GET /api/tls/domains, token-protected) and reconciles.
#
#   softosites-sync-domains.sh [--dry-run]
#
# Env: SYNC_URL (default http://127.0.0.1:3001/api/tls/domains), SYNC_TOKEN (= TLS_ASK_TOKEN of ShopNex; required),
#      SYNC_LIST_FILE (read this JSON file instead of calling SYNC_URL; for tests), STATE_DIR, MAX_REMOVALS (default 5),
#      RETRY_AFTER (seconds before a failed domain is retried, default 900), ADD_SCRIPT / REMOVE_SCRIPT (overrides).
# Safety: a failed or malformed fetch changes nothing; more than MAX_REMOVALS removals in one run is refused
# (set FORCE=1 to allow); one domain failing never blocks the others.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
SYNC_URL="${SYNC_URL:-http://127.0.0.1:3001/api/tls/domains}"
STATE_DIR="${STATE_DIR:-/var/lib/softosites-nginx}"
MAX_REMOVALS="${MAX_REMOVALS:-5}"
RETRY_AFTER="${RETRY_AFTER:-900}"
ADD_SCRIPT="${ADD_SCRIPT:-$SOS_DIR/softosites-domain-add.sh}"
REMOVE_SCRIPT="${REMOVE_SCRIPT:-$SOS_DIR/softosites-domain-remove.sh}"
FLAGS=(); is_dry && FLAGS=(--dry-run)

take_lock
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

if [ -n "${SYNC_LIST_FILE:-}" ]; then
  cp "$SYNC_LIST_FILE" "$WORK/list.json" || die "cannot read $SYNC_LIST_FILE"
else
  [ -n "${SYNC_TOKEN:-}" ] || die "SYNC_TOKEN is not set"
  curl -fsS --max-time 20 -H "x-sync-token: $SYNC_TOKEN" "$SYNC_URL" -o "$WORK/list.json" || die "could not fetch $SYNC_URL: nothing changed"
fi

# JSON -> "domain status" lines, in pure bash (no python/jq needed on the host). The list is machine-made by
# modules/softochain (listSyncDomains), so it is parsed strictly: anything else aborts before any change.
#   {"domains":[{"domain":"a.com","shop_id":"x","status":"live"},...]}
json="$(tr -d '\r\n' <"$WORK/list.json")"
obj='\{"domain":"[a-z0-9.-]+","shop_id":"[^"]*","status":"(live|suspended)"\}'
[[ "$json" =~ ^[[:space:]]*\{\"domains\":\[(${obj}(,${obj})*)?\]\}[[:space:]]*$ ]] || die "the list is not the expected JSON: nothing changed"
printf '%s' "$json" | grep -oE '"domain":"[a-z0-9.-]+","shop_id":"[^"]*","status":"(live|suspended)"' \
  | sed -E 's/^"domain":"([^"]+)".*"status":"([a-z]+)"$/\1 \2/' >"$WORK/desired.txt" || true
sort -o "$WORK/desired.txt" "$WORK/desired.txt"

# What is installed now: files we wrote, found by their marker
: >"$WORK/installed.txt"
shopt -s nullglob
for f in "$CONF_DIR"/softosites-*.conf; do
  head -1 "$f" | grep -q '^# managed-by: softosites' || continue
  d="$(sed -n 's/^# domain: \([^ ]*\).*/\1/p' "$f" | head -1)"
  [ -n "$d" ] && printf '%s\n' "$d" >>"$WORK/installed.txt"
done
sort -u -o "$WORK/installed.txt" "$WORK/installed.txt"

cut -d' ' -f1 "$WORK/desired.txt" | sort -u >"$WORK/desired-names.txt"
comm -13 "$WORK/desired-names.txt" "$WORK/installed.txt" >"$WORK/stale.txt"
n_stale="$(wc -l <"$WORK/stale.txt" | tr -d ' ')"
if [ "$n_stale" -gt "$MAX_REMOVALS" ] && [ "${FORCE:-0}" != "1" ]; then
  die "refusing to remove $n_stale domains in one run (limit $MAX_REMOVALS; FORCE=1 overrides): is ShopNex answering correctly?"
fi

mkdir -p "$STATE_DIR" 2>/dev/null || true
fail=0
while read -r d s; do
  [ -n "$d" ] || continue
  mark="$STATE_DIR/failed-$d"
  if [ -f "$mark" ] && [ $(( $(date +%s) - $(stat -c %Y "$mark" 2>/dev/null || echo 0) )) -lt "$RETRY_AFTER" ]; then
    log "$d: failed recently, retrying later"; continue
  fi
  extra=(); [ "$s" = suspended ] && extra=(--suspended)
  if "$ADD_SCRIPT" "${FLAGS[@]}" "${extra[@]}" "$d"; then rm -f "$mark"; else fail=$((fail+1)); is_dry || : >"$mark"; fi
done <"$WORK/desired.txt"
while read -r d; do
  [ -n "$d" ] || continue
  "$REMOVE_SCRIPT" "${FLAGS[@]}" --purge-cert "$d" || fail=$((fail+1))
  rm -f "$STATE_DIR/failed-$d" 2>/dev/null || true
done <"$WORK/stale.txt"
[ $fail -eq 0 ] || { log "$fail domain(s) failed"; exit 1; }
