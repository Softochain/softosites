#!/usr/bin/env bash
# Issue the wildcard certificate (APP_HOST and *.APP_HOST) with acme.sh and a DNS-01 challenge. Wildcards cannot use
# HTTP-01, and HestiaCP's v-add-letsencrypt-domain cannot do wildcards either, so this one needs your DNS provider's API.
#
#   APP_HOST=aisitebuilder.softochain.com ACME_DNS=dns_cf CF_Token=... CF_Account_ID=... ACME_EMAIL=you@example.com \
#     ./issue-wildcard-cert.sh [--dry-run]
#
# ACME_DNS is the acme.sh DNS plugin name (dns_cf = Cloudflare, dns_namecheap, ...); export that plugin's credential
# variables as its documentation says. The cert is installed to $CERT_ROOT/$APP_HOST/ and nginx is reloaded by acme.sh's
# own renewal cron. Nothing here is validated without your DNS provider's credentials.
set -uo pipefail
ACME_CLIENT=acme.sh
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
APP_HOST="$(printf '%s' "${APP_HOST:-}" | tr 'A-Z' 'a-z')"
valid_domain "$APP_HOST" || die "set APP_HOST"
: "${ACME_DNS:?set ACME_DNS (acme.sh DNS plugin, e.g. dns_cf)}"
[ -n "${ACME_EMAIL:-}" ] || is_dry || die "set ACME_EMAIL"
dir="$(cert_dir "$APP_HOST")"
cmd=("${ACME_SH_BIN:-acme.sh}" --issue --dns "$ACME_DNS" -d "$APP_HOST" -d "*.$APP_HOST" --server letsencrypt)
inst=("${ACME_SH_BIN:-acme.sh}" --install-cert -d "$APP_HOST" --fullchain-file "$dir/fullchain.pem" --key-file "$dir/privkey.pem" --reloadcmd "$RELOAD_CMD")
if is_dry; then say_dry "${cmd[*]}"; say_dry "mkdir -p $dir"; say_dry "${inst[*]}"; exit 0; fi
mkdir -p "$dir"
"${cmd[@]}"; rc=$?
[ $rc -eq 0 ] || [ $rc -eq 2 ] || die "acme.sh could not issue the certificate (exit $rc)"
"${inst[@]}" || die "acme.sh could not install the certificate"
log "wildcard certificate installed in $dir"
