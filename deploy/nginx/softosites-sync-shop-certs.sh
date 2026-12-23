#!/usr/bin/env bash
# Give every shop subdomain (<slug>.APP_HOST) its own Let's Encrypt certificate, without a DNS API.
# Run by a systemd timer every two minutes. A wildcard needs DNS-01 (the DNS provider's API); this does it with HTTP-01
# instead: ShopNex lists the live shops' hosts (GET /api/tls/shop-hosts, token-protected), each host missing a
# certificate gets one through the shared ACME webroot, and this writes one nginx server block per such host
# (SHOP_CONF) that includes the shared shop locations (SHOP_LOCATIONS). A host without a certificate yet is served by the
# *.APP_HOST block with the APP_HOST certificate, exactly as before.
#
#   softosites-sync-shop-certs.sh [--dry-run]
#
# Env: APP_HOST (required), SYNC_TOKEN (= TLS_ASK_TOKEN; required unless SYNC_LIST_FILE), SHOP_HOSTS_URL
#      (default http://127.0.0.1:3001/api/tls/shop-hosts), SYNC_LIST_FILE (read this JSON instead; for tests),
#      STATE_DIR, SHOP_CONF (default $CONF_DIR/softosites-00-shopcerts.conf), SHOP_LISTEN (listen values separated by
#      ';', must match the *.APP_HOST block; default "443 ssl http2;[::]:443 ssl http2"), ACME_EMAIL (optional),
#      MAX_NEW_PER_RUN (default 3), MAX_NEW_PER_WEEK (default 25), RETRY_AFTER (seconds, default 3600),
#      MAX_DELETES_PER_RUN (default 3).
# Rate-limit safety: Let's Encrypt allows 50 new certificates per registered domain per week and 5 failed validations
# per host per hour. This issues at most MAX_NEW_PER_RUN per run and MAX_NEW_PER_WEEK per rolling week (counted in
# STATE_DIR/issued.log), retries a failed host only after RETRY_AFTER, and a failed or malformed fetch changes nothing.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
APP_HOST="$(printf '%s' "${APP_HOST:-}" | tr 'A-Z' 'a-z')"
valid_domain "$APP_HOST" || die "set APP_HOST"
SHOP_HOSTS_URL="${SHOP_HOSTS_URL:-http://127.0.0.1:3001/api/tls/shop-hosts}"
STATE_DIR="${STATE_DIR:-/var/lib/softosites-nginx}"
SHOP_CONF="${SHOP_CONF:-$CONF_DIR/softosites-00-shopcerts.conf}"
SHOP_LISTEN="${SHOP_LISTEN:-443 ssl http2;[::]:443 ssl http2}"
MAX_NEW_PER_RUN="${MAX_NEW_PER_RUN:-3}"
MAX_NEW_PER_WEEK="${MAX_NEW_PER_WEEK:-25}"
RETRY_AFTER="${RETRY_AFTER:-3600}"
MAX_DELETES_PER_RUN="${MAX_DELETES_PER_RUN:-3}"
[ "$ACME_CLIENT" = certbot ] || die "shop certificates need ACME_CLIENT=certbot"
IFS=';' read -r -a listens <<<"$SHOP_LISTEN"
for l in "${listens[@]}"; do
  [[ "$l" =~ ^(\[[0-9a-f:]+\]:|[0-9.]+:)?[0-9]{1,5}\ ssl(\ http2)?$ ]] || die "SHOP_LISTEN: '$l' is not like '443 ssl' or '1.2.3.4:443 ssl'"
done

take_lock
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

if [ -n "${SYNC_LIST_FILE:-}" ]; then
  cp "$SYNC_LIST_FILE" "$WORK/list.json" || die "cannot read $SYNC_LIST_FILE"
else
  [ -n "${SYNC_TOKEN:-}" ] || die "SYNC_TOKEN is not set"
  curl -fsS --max-time 20 -H "x-sync-token: $SYNC_TOKEN" "$SHOP_HOSTS_URL" -o "$WORK/list.json" || die "could not fetch $SHOP_HOSTS_URL: nothing changed"
fi

# {"hosts":["a.APP_HOST",...]}: parsed strictly, anything else aborts before any change
json="$(tr -d '\r\n' <"$WORK/list.json")"
item='"[a-z0-9.-]+"'
[[ "$json" =~ ^[[:space:]]*\{\"hosts\":\[(${item}(,${item})*)?\]\}[[:space:]]*$ ]] || die "the list is not the expected JSON: nothing changed"
: >"$WORK/hosts.txt"
while read -r h; do
  [ -n "$h" ] || continue
  label="${h%."$APP_HOST"}"
  # exactly one label under APP_HOST, nothing else
  if [ "$label" = "$h" ] || [[ ! "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || ! valid_domain "$h"; then
    log "ignoring $h: not a single label under $APP_HOST"; continue
  fi
  printf '%s\n' "$h" >>"$WORK/hosts.txt"
done < <(printf '%s' "$json" | grep -oE '"[a-z0-9.-]+"' | tr -d '"' | grep -v '^hosts$')
sort -u -o "$WORK/hosts.txt" "$WORK/hosts.txt"

mkdir -p "$STATE_DIR" 2>/dev/null || true
now="$(date +%s)"
week_count() {
  [ -f "$STATE_DIR/issued.log" ] || { echo 0; return; }
  awk -v since=$(( now - 7*24*3600 )) '$1 >= since' "$STATE_DIR/issued.log" | wc -l | tr -d ' '
}

issued_now=0; fail=0
while read -r h; do
  cert_exists "$h" && continue
  mark="$STATE_DIR/shopcert-failed-$h"
  if [ -f "$mark" ] && [ $(( now - $(stat -c %Y "$mark" 2>/dev/null || echo 0) )) -lt "$RETRY_AFTER" ]; then
    log "$h: failed recently, retrying later"; continue
  fi
  if [ "$issued_now" -ge "$MAX_NEW_PER_RUN" ]; then log "$h: per-run limit reached, next run"; continue; fi
  if [ "$(week_count)" -ge "$MAX_NEW_PER_WEEK" ]; then log "$h: weekly limit ($MAX_NEW_PER_WEEK) reached, waiting"; continue; fi
  if is_dry; then say_dry "issue certificate for $h (webroot $ACME_WEBROOT)"; issued_now=$((issued_now+1)); continue; fi
  mkdir -p "$ACME_WEBROOT"
  email=(--register-unsafely-without-email); [ -n "${ACME_EMAIL:-}" ] && email=(-m "$ACME_EMAIL")
  if "${CERTBOT_BIN:-certbot}" certonly --webroot -w "$ACME_WEBROOT" -d "$h" --cert-name "$h" --key-type ecdsa \
       --non-interactive --agree-tos "${email[@]}" --keep-until-expiring >&2 && cert_exists "$h"; then
    printf '%s %s\n' "$now" "$h" >>"$STATE_DIR/issued.log"
    rm -f "$mark"; issued_now=$((issued_now+1))
    log "$h: certificate issued"
  else
    : >"$mark"; fail=$((fail+1))
    printf '%s %s\n' "$now" "$h" >>"$STATE_DIR/issued.log"  # a failed order still counts towards the limits
    log "$h: certificate NOT issued (retry after ${RETRY_AFTER}s)"
  fi
done <"$WORK/hosts.txt"

# One server block per listed host that has a certificate, each including the shared shop locations. nginx loads these
# certificates at start/reload (as root), and an exact server_name wins over *.APP_HOST, which stays the fallback.
SHOP_LOCATIONS_CHANGED=0
[ -f "$SHOP_LOCATIONS" ] && cp -p "$SHOP_LOCATIONS" "$WORK/locations.prev"
ensure_proxy_snippet; ensure_cache_files; ensure_shop_locations
{
  printf '# managed-by: softosites (softosites-sync-shop-certs.sh); do not edit by hand\n'
  while read -r h; do
    cert_exists "$h" || continue
    printf 'server {\n'
    for l in "${listens[@]}"; do printf '    listen %s;\n' "$l"; done
    printf '    server_name %s;\n    ssl_certificate     %s/fullchain.pem;\n    ssl_certificate_key %s/privkey.pem;\n    include %s;\n}\n' \
      "$h" "$(cert_dir "$h")" "$(cert_dir "$h")" "$SHOP_LOCATIONS"
  done <"$WORK/hosts.txt"
} >"$WORK/shops.conf"
if ! [ -f "$SHOP_CONF" ] || ! cmp -s "$SHOP_CONF" "$WORK/shops.conf"; then
  install_conf "$SHOP_CONF" "$WORK/shops.conf" || { log "could not install $SHOP_CONF"; fail=$((fail+1)); }
elif [ "$SHOP_LOCATIONS_CHANGED" = 1 ] && ! is_dry; then
  # Only the shared include changed: it must be tested and loaded too, or nginx keeps serving the old one
  if ! nginx_test || ! nginx_reload; then
    log "nginx refused the new $SHOP_LOCATIONS: restoring the previous one"
    if [ -f "$WORK/locations.prev" ]; then cp -p "$WORK/locations.prev" "$SHOP_LOCATIONS"; else rm -f "$SHOP_LOCATIONS"; fi
    nginx_test && nginx_reload || log "WARNING: nginx still failing after restoring $SHOP_LOCATIONS"
    fail=$((fail+1))
  fi
fi

# Certificates of shops that are gone: no longer in the blocks above; delete a few per run so renewals stop
deleted=0
shopt -s nullglob
# An empty list deletes nothing: that is far more likely a ShopNex problem than every shop being gone
[ -s "$WORK/hosts.txt" ] || MAX_DELETES_PER_RUN=0
# and nothing while nginx may still reference an old block
[ $fail -eq 0 ] || MAX_DELETES_PER_RUN=0
for d in "$CERT_ROOT"/*."$APP_HOST"; do
  h="$(basename "$d")"
  grep -qxF "$h" "$WORK/hosts.txt" && continue
  [ "$deleted" -ge "$MAX_DELETES_PER_RUN" ] && break
  if is_dry; then say_dry "delete certificate $h"; else "${CERTBOT_BIN:-certbot}" delete --cert-name "$h" --non-interactive >&2 || true; fi
  deleted=$((deleted+1))
done
[ $fail -eq 0 ] || { log "$fail failure(s)"; exit 1; }
exit 0
