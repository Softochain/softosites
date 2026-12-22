#!/usr/bin/env bash
# Certificate renewal -> nginx reload.
#   Installed as a certbot deploy hook (/etc/letsencrypt/renewal-hooks/deploy/softosites-reload.sh): certbot runs it after
#   every successful renewal. It tests the nginx config, reloads, and alerts if either step fails.
#   softosites-cert-hook.sh --install   copy this script into certbot's deploy-hook directory
#   softosites-cert-hook.sh --check     verify the whole chain is in place (read-only, exit 1 on a problem):
#                                       hook installed + executable, certbot timer/cron active, nginx -t passes, every
#                                       CERT_HOSTS certificate readable and not about to expire, and (with RUN_DRY_RENEW=1)
#                                       `certbot renew --dry-run` succeeds
#   (no argument)                       the deploy-hook action itself
# acme.sh certificates reload through the --reloadcmd that deploy/nginx/issue-wildcard-cert.sh already sets.
set -uo pipefail
OPS_NAME=softosites-cert-hook; export OPS_NAME
# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

HOOK_DIR="${HOOK_DIR:-/etc/letsencrypt/renewal-hooks/deploy}"
HOOK_NAME="softosites-reload.sh"
NGINX_TEST_CMD="${NGINX_TEST_CMD:-nginx -t}"
RELOAD_CMD="${RELOAD_CMD:-systemctl reload nginx}"
CERT_ROOT="${CERT_ROOT:-/etc/letsencrypt/live}"
CERT_HOSTS="${CERT_HOSTS:-}"
CERT_WARN_DAYS="${CERT_WARN_DAYS:-14}"
CERTBOT_BIN="${CERTBOT_BIN:-certbot}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"

run_cmd() { local -a c; read -r -a c <<<"$1"; "${c[@]}"; }

case "${1:-}" in
  --install)
    [ -d "$HOOK_DIR" ] || die "$HOOK_DIR does not exist: is certbot installed?"
    if is_dry; then log "dry-run: would install $HOOK_DIR/$HOOK_NAME"; exit 0; fi
    # A small wrapper, so the real script and lib.sh stay in the repo checkout and update with it.
    self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
    printf '#!/bin/sh\n# installed by softosites-cert-hook.sh --install\nset -a\n[ -r /etc/softosites/ops.env ] && . /etc/softosites/ops.env\nset +a\nexec "%s"\n' "$self" > "$HOOK_DIR/$HOOK_NAME"
    chmod 0755 "$HOOK_DIR/$HOOK_NAME"
    log "installed $HOOK_DIR/$HOOK_NAME"; exit 0 ;;
  --check)
    problems=0
    bad() { log "PROBLEM: $*"; problems=$((problems + 1)); }
    ok() { log "ok: $*"; }
    if [ -x "$HOOK_DIR/$HOOK_NAME" ]; then ok "deploy hook installed ($HOOK_DIR/$HOOK_NAME)"; else bad "deploy hook missing or not executable: run $0 --install"; fi
    if command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1 && "$SYSTEMCTL_BIN" is-active --quiet certbot.timer 2>/dev/null; then ok "certbot.timer is active"
    elif [ -f /etc/cron.d/certbot ]; then ok "certbot cron entry present (/etc/cron.d/certbot)"
    else bad "no certbot.timer and no /etc/cron.d/certbot: certificates will not renew by themselves"; fi
    if run_cmd "$NGINX_TEST_CMD" >/dev/null 2>&1; then ok "nginx config test passes"; else bad "nginx config test FAILS ($NGINX_TEST_CMD): a renewal reload would fail"; fi
    if command -v openssl >/dev/null 2>&1; then
      for h in $CERT_HOSTS; do
        f="$CERT_ROOT/$h/fullchain.pem"
        if [ ! -r "$f" ]; then bad "certificate missing: $f"
        elif openssl x509 -checkend "$((CERT_WARN_DAYS * 86400))" -noout -in "$f" >/dev/null 2>&1; then ok "certificate $h valid for > $CERT_WARN_DAYS days"
        else bad "certificate $h expires within $CERT_WARN_DAYS days"; fi
      done
    fi
    if [ "${RUN_DRY_RENEW:-0}" = "1" ]; then
      if "$CERTBOT_BIN" renew --dry-run --deploy-hook "$HOOK_DIR/$HOOK_NAME" >/dev/null 2>&1; then ok "certbot renew --dry-run succeeds"; else bad "certbot renew --dry-run FAILED"; fi
    fi
    if [ "$problems" -eq 0 ]; then log "renewal chain OK"; exit 0; fi
    exit 1 ;;
  "")
    if ! run_cmd "$NGINX_TEST_CMD" >/dev/null 2>&1; then
      alert "certificate renewed but nginx config test FAILED: nginx NOT reloaded" "renewed: ${RENEWED_LINEAGE:-unknown}; fix the config, then: $RELOAD_CMD"
      exit 1
    fi
    if ! run_cmd "$RELOAD_CMD" >/dev/null 2>&1; then
      alert "certificate renewed but nginx reload FAILED" "renewed: ${RENEWED_LINEAGE:-unknown}; command: $RELOAD_CMD"
      exit 1
    fi
    log "nginx reloaded after renewal of ${RENEWED_LINEAGE:-unknown}"; exit 0 ;;
  *) echo "usage: $0 [--install|--check]" >&2; exit 2 ;;
esac
