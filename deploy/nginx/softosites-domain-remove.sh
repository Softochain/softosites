#!/usr/bin/env bash
# Stop serving a customer's domain. Idempotent: a domain that is not installed is not an error.
#
#   softosites-domain-remove.sh [--dry-run] [--purge-cert] <domain>
#
# Removes the nginx block (nginx -t before reload, restored if nginx refuses). --purge-cert also deletes the
# certificate so `certbot renew` stops trying to renew a domain nobody serves any more.
# Exit codes: 0 removed or not installed, 1 failed (block restored), 2 bad usage.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PURGE=0
DOMAIN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --purge-cert) PURGE=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    -*) log "unknown option $1"; exit 2 ;;
    *) [ -z "$DOMAIN" ] && DOMAIN="$1" || { log "one domain at a time"; exit 2; } ;;
  esac
  shift
done
DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z')"
valid_domain "$DOMAIN" || { log "not a valid domain: '$DOMAIN'"; exit 2; }
domain_allowed "$DOMAIN" || { log "$DOMAIN is a platform name: refusing"; exit 2; }

take_lock
CONF="$(conf_path "$DOMAIN")"
if [ ! -e "$CONF" ]; then
  log "$DOMAIN: not installed"
else
  # Never delete a file this script family did not write
  head -1 "$CONF" | grep -q '^# managed-by: softosites' || die "$CONF is not managed by softosites: leaving it alone"
  remove_conf "$CONF" || exit 1
  log "$DOMAIN: removed"
fi
if [ $PURGE -eq 1 ] && cert_exists "$DOMAIN"; then
  if is_dry; then
    say_dry "delete the certificate of $DOMAIN ($ACME_CLIENT)"
  else
    case "$ACME_CLIENT" in
      certbot) "${CERTBOT_BIN:-certbot}" delete --cert-name "$DOMAIN" --non-interactive >&2 || log "certbot delete failed (ignored)" ;;
      acme.sh) "${ACME_SH_BIN:-acme.sh}" --remove -d "$DOMAIN" >&2 || true; rm -rf "$(cert_dir "$DOMAIN")" ;;
    esac
  fi
fi
exit 0
