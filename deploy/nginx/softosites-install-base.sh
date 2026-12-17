#!/usr/bin/env bash
# Install (or update) the nginx config for the platform host and all shop subdomains:
#   APP_HOST (aisitebuilder.softochain.com) and *.APP_HOST -> ShopNex admin + storefront containers.
#
#   APP_HOST=aisitebuilder.softochain.com softosites-install-base.sh [--dry-run]
#
# Needs the wildcard certificate first (issue-wildcard-cert.sh). Tested with `nginx -t` before reload; rolled back on failure.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
APP_HOST="$(printf '%s' "${APP_HOST:-}" | tr 'A-Z' 'a-z')"
valid_domain "$APP_HOST" || die "set APP_HOST to the platform host, e.g. aisitebuilder.softochain.com"
CERT_NAME="${CERT_NAME:-$APP_HOST}"
take_lock
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cert_exists "$CERT_NAME" || is_dry || die "no certificate at $(cert_dir "$CERT_NAME"): run issue-wildcard-cert.sh first"
render "$TEMPLATE_DIR/base.conf.template" "APP_HOST=$APP_HOST" "CERT_DIR=$(cert_dir "$CERT_NAME")" "ACME_WEBROOT=$ACME_WEBROOT" \
  "ADMIN_UPSTREAM=$ADMIN_UPSTREAM" "STOREFRONT_UPSTREAM=$STOREFRONT_UPSTREAM" "PROXY_SNIPPET=$PROXY_SNIPPET" >"$WORK/base.conf"
is_dry && { say_dry "rendered base config:"; cat "$WORK/base.conf"; }
ensure_proxy_snippet
mkdir -p "$ACME_WEBROOT" 2>/dev/null || true
CONF="$CONF_DIR/softosites-00-base.conf"
if ! is_dry && [ -e "$CONF" ] && cmp -s "$CONF" "$WORK/base.conf"; then log "base config unchanged"; exit 0; fi
install_conf "$CONF" "$WORK/base.conf" || die "base config not installed (previous state restored)"
log "base config installed for $APP_HOST"
