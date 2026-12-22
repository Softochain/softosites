#!/usr/bin/env bash
# Shared helpers for the SoftoSites ops scripts (backup, restore, healthcheck, cert hook). Sourced, never run.
# Config comes from the environment; systemd units load /etc/softosites/ops.env (see ops.env.example).
# shellcheck shell=bash
# shellcheck disable=SC2034

OPS_NAME="${OPS_NAME:-softosites-ops}"   # prefix of every log line; each script sets its own
HOST_LABEL="${HOST_LABEL:-$(hostname 2>/dev/null || echo host)}"
DRY_RUN="${DRY_RUN:-0}"

log() { printf '[%s] %s %s\n' "$OPS_NAME" "$(date -u +%FT%TZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
is_dry() { [ "$DRY_RUN" = "1" ]; }
need() { command -v "$1" >/dev/null 2>&1 || die "missing command: $1"; }

# alert <subject> <body>: send to ALERT_WEBHOOK_URL (JSON {"text":...}, works for Slack/Discord-compatible/ntfy-style
# receivers that take text) and/or ALERT_EMAIL (needs a local `mail`, `mailx` or `sendmail`). Never fails the caller:
# a broken alert channel is logged, not fatal. Never prints the webhook URL (it is a secret).
alert() {
  local subject="$1" body="${2:-}" sent=0
  log "ALERT: $subject"
  if is_dry; then log "dry-run: alert not sent"; return 0; fi
  if [ -n "${ALERT_WEBHOOK_URL:-}" ] && command -v curl >/dev/null 2>&1; then
    local payload
    payload="$(json_text "[$HOST_LABEL] $subject${body:+ - $body}")"
    if curl -fsS --max-time 15 -H 'content-type: application/json' -d "$payload" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1; then
      sent=1
    else
      log "webhook alert failed"
    fi
  fi
  if [ -n "${ALERT_EMAIL:-}" ]; then
    local text="$subject"$'\n\n'"$body"
    if command -v mail >/dev/null 2>&1; then
      if printf '%s\n' "$text" | mail -s "[$HOST_LABEL] $subject" "$ALERT_EMAIL"; then sent=1; else log "mail alert failed"; fi
    elif command -v sendmail >/dev/null 2>&1; then
      if printf 'To: %s\nSubject: [%s] %s\n\n%s\n' "$ALERT_EMAIL" "$HOST_LABEL" "$subject" "$body" | sendmail -t; then sent=1; else log "sendmail alert failed"; fi
    else
      log "ALERT_EMAIL is set but neither mail nor sendmail exists"
    fi
  fi
  [ "$sent" = "1" ] || log "WARNING: no alert channel delivered (set ALERT_WEBHOOK_URL or ALERT_EMAIL)"
  return 0
}

# json_text <string>: {"text":"..."} with JSON escaping, no jq needed
json_text() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/\\n}"; s="${s//$'\r'/}"; s="${s//$'\t'/ }"
  printf '{"text":"%s"}' "$s"
}

# Container engine for exec/volume commands
engine() {
  if [ -n "${CONTAINER_ENGINE:-}" ]; then printf '%s' "$CONTAINER_ENGINE"; return; fi
  command -v podman >/dev/null 2>&1 && { printf podman; return; }
  command -v docker >/dev/null 2>&1 && { printf docker; return; }
  die "neither podman nor docker found"
}
