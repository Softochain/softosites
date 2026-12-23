#!/usr/bin/env bash
# Install (or update) the nginx config for the platform host and all shop subdomains:
#   APP_HOST (aisitebuilder.softochain.com) and *.APP_HOST -> ShopNex admin + storefront containers.
#
#   APP_HOST=aisitebuilder.softochain.com PROVISION_ALLOW_IPS="127.0.0.1 ::1 <server IP>" softosites-install-base.sh [--dry-run]
#
# PROVISION_ALLOW_IPS (required): the only addresses that may call /api/softochain/ on APP_HOST (FOSSBilling runs on this
# server; when it calls the public host name the request arrives from the server's own public IP). IPv4/IPv6 addresses or
# CIDR ranges, space separated; a /0 range is refused.
#
# Needs the wildcard certificate first (issue-wildcard-cert.sh). Tested with `nginx -t` before reload; rolled back on failure.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
APP_HOST="$(printf '%s' "${APP_HOST:-}" | tr 'A-Z' 'a-z')"
valid_domain "$APP_HOST" || die "set APP_HOST to the platform host, e.g. aisitebuilder.softochain.com"
CERT_NAME="${CERT_NAME:-$APP_HOST}"

# An IPv4 or IPv6 address, optionally with a prefix length; never a /0 (that would allow everyone)
valid_ip_or_cidr() {
  local a="$1" ip="${1%%/*}" len=""
  [[ "$a" == */* ]] && len="${a#*/}"
  if [ -n "$len" ] || [[ "$a" == */ ]]; then
    [[ "$len" =~ ^[0-9]{1,3}$ ]] || return 1
    [ "$len" -ge 1 ] || return 1
  fi
  if [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
    local o; for o in "${BASH_REMATCH[@]:1}"; do [ "$((10#$o))" -le 255 ] || return 1; done
    [ -z "$len" ] || [ "$len" -le 32 ] || return 1
    return 0
  fi
  [[ "$ip" == *:* && "$ip" =~ ^[0-9A-Fa-f:]{2,39}$ ]] || return 1
  [ -z "$len" ] || [ "$len" -le 128 ] || return 1
  return 0
}
[ -n "${PROVISION_ALLOW_IPS:-}" ] || die "set PROVISION_ALLOW_IPS to the addresses allowed to call /api/softochain/ (e.g. \"127.0.0.1 ::1 <server IP>\")"
PROVISION_ALLOW="    location ^~ /api/softochain/ {"
for ip in $PROVISION_ALLOW_IPS; do
  valid_ip_or_cidr "$ip" || die "PROVISION_ALLOW_IPS: '$ip' is not an IP address or CIDR range (a /0 is refused)"
  PROVISION_ALLOW+=$'\n'"        allow $ip;"
done
PROVISION_ALLOW+=$'\n'"        deny all;"$'\n'"        proxy_pass http://$ADMIN_UPSTREAM;"$'\n'"        include $PROXY_SNIPPET;"$'\n'"    }"
take_lock
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cert_exists "$CERT_NAME" || is_dry || die "no certificate at $(cert_dir "$CERT_NAME"): run issue-wildcard-cert.sh first"
render "$TEMPLATE_DIR/base.conf.template" "APP_HOST=$APP_HOST" "CERT_DIR=$(cert_dir "$CERT_NAME")" "ACME_WEBROOT=$ACME_WEBROOT" \
  "ADMIN_UPSTREAM=$ADMIN_UPSTREAM" "STOREFRONT_UPSTREAM=$STOREFRONT_UPSTREAM" "PROXY_SNIPPET=$PROXY_SNIPPET" "PROVISION_ALLOW=$PROVISION_ALLOW" "CACHE_SNIPPET=$CACHE_SNIPPET" "SHOP_LOCATIONS=$SHOP_LOCATIONS" >"$WORK/base.conf"
is_dry && { say_dry "rendered base config:"; cat "$WORK/base.conf"; }
ensure_proxy_snippet
ensure_cache_files
mkdir -p "$ACME_WEBROOT" 2>/dev/null || true
ensure_shop_locations
CONF="$CONF_DIR/softosites-00-base.conf"
if ! is_dry && [ -e "$CONF" ] && cmp -s "$CONF" "$WORK/base.conf"; then log "base config unchanged"; exit 0; fi
install_conf "$CONF" "$WORK/base.conf" || die "base config not installed (previous state restored)"
log "base config installed for $APP_HOST"
