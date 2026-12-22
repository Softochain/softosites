#!/usr/bin/env bash
# SoftoSites healthcheck for cron / a systemd timer (every minute or two). Alerts on failure, once per outage (repeats every
# ALERT_REPEAT_MIN while it lasts) and once on recovery. Exit 0 = all healthy, 1 = something failed.
# Checks: admin /api/healthz (includes the database), storefront, the public URL through nginx, certificate expiry,
# disk usage, and that the last backup is recent. Config: environment (ops.env.example).
set -uo pipefail
OPS_NAME=softosites-healthcheck; export OPS_NAME
# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

ADMIN_HEALTH_URL="${ADMIN_HEALTH_URL:-http://127.0.0.1:3001/api/healthz}"
STOREFRONT_URL="${STOREFRONT_URL:-http://127.0.0.1:4321/}"
PUBLIC_HEALTH_URL="${PUBLIC_HEALTH_URL:-}"
CERT_ROOT="${CERT_ROOT:-/etc/letsencrypt/live}"
CERT_HOSTS="${CERT_HOSTS:-}"
CERT_WARN_DAYS="${CERT_WARN_DAYS:-14}"
DISK_PATHS="${DISK_PATHS:-/}"
DISK_MAX_PERCENT="${DISK_MAX_PERCENT:-85}"
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-30}"
ALERT_REPEAT_MIN="${ALERT_REPEAT_MIN:-180}"
STATE_DIR="${STATE_DIR:-/var/lib/softosites-ops}"
CURL_BIN="${CURL_BIN:-curl}"
need "$CURL_BIN"
mkdir -p "$STATE_DIR" 2>/dev/null || true

failures=()
fail() { failures+=("$1"); log "FAIL: $1"; }

# http_ok <label> <url> <mode>: mode "2xx" needs 200-299, "lt500" accepts any status below 500 (a storefront may redirect)
http_ok() {
  local label="$1" url="$2" mode="$3" code
  code="$("$CURL_BIN" -sS -o /dev/null -w '%{http_code}' --max-time 10 "$url" 2>/dev/null)" || code=000
  if [ "$mode" = 2xx ]; then [[ "$code" =~ ^2[0-9][0-9]$ ]] || fail "$label returned HTTP $code"
  else [[ "$code" =~ ^[0-4][0-9][0-9]$ && "$code" != 000 ]] || fail "$label returned HTTP $code"; fi
}

http_ok "admin health (db)" "$ADMIN_HEALTH_URL" 2xx
http_ok "storefront" "$STOREFRONT_URL" lt500
[ -n "$PUBLIC_HEALTH_URL" ] && http_ok "public URL via nginx" "$PUBLIC_HEALTH_URL" 2xx

# Certificates: expiry and readability. openssl -checkend takes seconds.
if [ -n "$CERT_HOSTS" ]; then
  if command -v openssl >/dev/null 2>&1; then
    for h in $CERT_HOSTS; do
      f="$CERT_ROOT/$h/fullchain.pem"
      if [ ! -r "$f" ]; then fail "certificate file missing or unreadable: $f"
      elif ! openssl x509 -checkend "$((CERT_WARN_DAYS * 86400))" -noout -in "$f" >/dev/null 2>&1; then
        fail "certificate for $h expires within $CERT_WARN_DAYS days (renewal is not working: run deploy/ops/softosites-cert-hook.sh --check)"
      fi
    done
  else log "openssl missing: certificate check skipped"; fi
fi

# Disk
for p in $DISK_PATHS; do
  [ -e "$p" ] || continue
  used="$(df -P "$p" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')"
  [[ "$used" =~ ^[0-9]+$ ]] && [ "$used" -ge "$DISK_MAX_PERCENT" ] && fail "disk $p is ${used}% full (limit $DISK_MAX_PERCENT%)"
done

# Backups: the backup script writes this stamp on success. A missing stamp is a failure once BACKUP_MAX_AGE_HOURS is relevant.
stamp="$STATE_DIR/last-backup-ok"
if [ "${CHECK_BACKUP:-1}" = "1" ]; then
  if [ -f "$stamp" ]; then
    age_h=$(( ( $(date -u +%s) - $(cat "$stamp") ) / 3600 ))
    [ "$age_h" -le "$BACKUP_MAX_AGE_HOURS" ] || fail "last successful backup was ${age_h}h ago (limit ${BACKUP_MAX_AGE_HOURS}h)"
  else
    fail "no successful backup recorded yet ($stamp missing)"
  fi
fi

state="$STATE_DIR/healthcheck.state"      # "<status> <epoch of last alert>"
read -r prev last_alert < "$state" 2>/dev/null || { prev=ok; last_alert=0; }
now="$(date -u +%s)"

if [ "${#failures[@]}" -eq 0 ]; then
  log "all checks passed"
  if [ "$prev" = "fail" ]; then alert "RECOVERED: all SoftoSites checks pass again" ""; fi
  is_dry || echo "ok 0" > "$state"
  exit 0
fi

summary="$(printf '%s\n' "${failures[@]}")"
if [ "$prev" != "fail" ] || [ $(( (now - last_alert) / 60 )) -ge "$ALERT_REPEAT_MIN" ]; then
  alert "SoftoSites check FAILED (${#failures[@]} problem(s))" "$summary"
  is_dry || echo "fail $now" > "$state"
else
  log "still failing; alert already sent $(( (now - last_alert) / 60 )) min ago"
fi
exit 1
