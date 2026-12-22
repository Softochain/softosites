#!/usr/bin/env bash
# Serve a customer's own domain: certificate + nginx server block. Idempotent; safe to run every minute.
#
#   softosites-domain-add.sh [--dry-run] [--suspended] <domain>
#
# 1. validates the name (and refuses the platform's own names)
# 2. no certificate yet: installs a port-80 block, asks Let's Encrypt over HTTP-01 (webroot), then
# 3. installs the full block (80 -> 443, / -> storefront, /admin + /api + /checkout -> admin, /site-admin -> /admin)
# Every nginx change is `nginx -t`-tested before reload and rolled back if it fails.
# --suspended adds `X-Robots-Tag: noindex` (the shop itself already answers with the closed page).
# Exit codes: 0 done or unchanged, 1 failed (previous state restored), 2 bad usage / invalid domain.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

STATUS=live
DOMAIN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --suspended) STATUS=suspended ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    -*) log "unknown option $1"; exit 2 ;;
    *) [ -z "$DOMAIN" ] && DOMAIN="$1" || { log "one domain at a time"; exit 2; } ;;
  esac
  shift
done
DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z')"
valid_domain "$DOMAIN" || { log "not a valid domain: '$DOMAIN'"; exit 2; }
domain_allowed "$DOMAIN" || { log "$DOMAIN is a platform name, not a customer domain"; exit 2; }

take_lock
CONF="$(conf_path "$DOMAIN")"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

args=("DOMAIN=$DOMAIN" "STATUS=$STATUS" "ACME_WEBROOT=$ACME_WEBROOT" "CERT_DIR=$(cert_dir "$DOMAIN")"
      "ADMIN_UPSTREAM=$ADMIN_UPSTREAM" "STOREFRONT_UPSTREAM=$STOREFRONT_UPSTREAM" "PROXY_SNIPPET=$PROXY_SNIPPET" "CACHE_SNIPPET=$CACHE_SNIPPET")
if [ "$STATUS" = suspended ]; then
  args+=('ROBOTS_LINE=    add_header X-Robots-Tag "noindex, nofollow" always;')
else
  args+=('ROBOTS_LINE=')
fi

# Phase 1: a certificate is needed
if ! cert_exists "$DOMAIN"; then
  [ -n "${ACME_EMAIL:-}" ] || is_dry || die "ACME_EMAIL is not set"
  render "$TEMPLATE_DIR/custom-domain-acme.conf.template" "${args[@]}" >"$WORK/acme.conf"
  if is_dry; then
    say_dry "no certificate for $DOMAIN yet"
    say_dry "mkdir -p $ACME_WEBROOT"
    install_conf "$CONF" "$WORK/acme.conf"
    say_dry "issue certificate ($ACME_CLIENT, webroot $ACME_WEBROOT) for $DOMAIN"
  else
    mkdir -p "$ACME_WEBROOT"
    ensure_proxy_snippet; ensure_cache_files
    install_conf "$CONF" "$WORK/acme.conf" || die "could not install the port-80 block for $DOMAIN"
    issued=0
    case "$ACME_CLIENT" in
      certbot)
        "${CERTBOT_BIN:-certbot}" certonly --webroot -w "$ACME_WEBROOT" -d "$DOMAIN" --cert-name "$DOMAIN" \
          --non-interactive --agree-tos -m "$ACME_EMAIL" --keep-until-expiring >&2 && issued=1 ;;
      acme.sh)
        mkdir -p "$(cert_dir "$DOMAIN")"
        "${ACME_SH_BIN:-acme.sh}" --issue -d "$DOMAIN" -w "$ACME_WEBROOT" --server letsencrypt >&2
        rc=$?
        # 0 = issued, 2 = still valid (skipped)
        if [ $rc -eq 0 ] || [ $rc -eq 2 ]; then
          "${ACME_SH_BIN:-acme.sh}" --install-cert -d "$DOMAIN" --fullchain-file "$(cert_dir "$DOMAIN")/fullchain.pem" \
            --key-file "$(cert_dir "$DOMAIN")/privkey.pem" --reloadcmd "$RELOAD_CMD" >&2 && issued=1
        fi ;;
      *) die "ACME_CLIENT must be certbot or acme.sh" ;;
    esac
    if [ $issued -ne 1 ] || ! cert_exists "$DOMAIN"; then
      log "certificate for $DOMAIN was not issued (is its A record pointing here?): removing the port-80 block"
      remove_conf "$CONF" || true
      exit 1
    fi
  fi
fi

# Phase 2: the full block
render "$TEMPLATE_DIR/custom-domain.conf.template" "${args[@]}" >"$WORK/full.conf"
if is_dry; then
  say_dry "certificate present or will be issued; final block for $DOMAIN (status $STATUS):"
  cat "$WORK/full.conf"
  install_conf "$CONF" "$WORK/full.conf"
  exit 0
fi
if [ -e "$CONF" ] && cmp -s "$CONF" "$WORK/full.conf"; then
  log "$DOMAIN: unchanged"
  exit 0
fi
ensure_proxy_snippet
ensure_cache_files
install_conf "$CONF" "$WORK/full.conf" || die "could not install the block for $DOMAIN (previous state restored)"
log "$DOMAIN: serving ($STATUS)"
