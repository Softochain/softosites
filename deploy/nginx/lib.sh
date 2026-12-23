#!/usr/bin/env bash
# Shared helpers for the SoftoSites nginx scripts. Sourced, never run. Runs on the HOST (HestiaCP nginx), not in Podman.
#
# Everything that touches the system can be redirected by environment so the scripts can be tested without nginx:
#   CONF_DIR            where nginx reads conf files          (default /etc/nginx/conf.d)
#   PROXY_SNIPPET       shared proxy headers include          (default /etc/nginx/softosites-proxy.inc)
#   CACHE_SNIPPET       storefront microcache include         (default /etc/nginx/softosites-storefront-cache.inc)
#   SHOP_LOCATIONS      what a shop subdomain serves (include) (default /etc/nginx/softosites-shop-locations.inc)
#   CACHE_DIR           microcache files                      (default /var/cache/nginx/softosites)
#   CACHE_MAX_SIZE      microcache size on disk               (default 1g)
#   NGINX_TEST_CMD      config test command                   (default "nginx -t")
#   RELOAD_CMD          reload command                        (default "systemctl reload nginx")
#   ADMIN_UPSTREAM      host:port of the admin container      (default 127.0.0.1:3001)
#   STOREFRONT_UPSTREAM host:port of the storefront container (default 127.0.0.1:4321)
#   ACME_WEBROOT        webroot for HTTP-01 challenges        (default /var/www/softosites-acme)
#   ACME_CLIENT         certbot | acme.sh                     (default certbot)
#   ACME_EMAIL          account email (required to issue)
#   CERT_ROOT           where certs live; <CERT_ROOT>/<domain>/{fullchain,privkey}.pem
#                       (default /etc/letsencrypt/live for certbot, /etc/softosites/certs for acme.sh)
#   ROOT_HOST           the platform host (aisitebuilder.softochain.com): never accepted as a customer domain
#   LOCK_FILE           (default /var/lock/softosites-nginx.lock)
#   DRY_RUN=1           print what would happen, change nothing
# shellcheck shell=bash

SOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_DIR="${TEMPLATE_DIR:-$SOS_DIR/templates}"
CONF_DIR="${CONF_DIR:-/etc/nginx/conf.d}"
PROXY_SNIPPET="${PROXY_SNIPPET:-/etc/nginx/softosites-proxy.inc}"
CACHE_SNIPPET="${CACHE_SNIPPET:-/etc/nginx/softosites-storefront-cache.inc}"
SHOP_LOCATIONS="${SHOP_LOCATIONS:-/etc/nginx/softosites-shop-locations.inc}"
CACHE_DIR="${CACHE_DIR:-/var/cache/nginx/softosites}"
CACHE_MAX_SIZE="${CACHE_MAX_SIZE:-1g}"
NGINX_TEST_CMD="${NGINX_TEST_CMD:-nginx -t}"
RELOAD_CMD="${RELOAD_CMD:-systemctl reload nginx}"
ADMIN_UPSTREAM="${ADMIN_UPSTREAM:-127.0.0.1:3001}"
STOREFRONT_UPSTREAM="${STOREFRONT_UPSTREAM:-127.0.0.1:4321}"
ACME_WEBROOT="${ACME_WEBROOT:-/var/www/softosites-acme}"
ACME_CLIENT="${ACME_CLIENT:-certbot}"
ROOT_HOST="${ROOT_HOST:-}"
LOCK_FILE="${LOCK_FILE:-/var/lock/softosites-nginx.lock}"
DRY_RUN="${DRY_RUN:-0}"
if [ -z "${CERT_ROOT:-}" ]; then
  if [ "$ACME_CLIENT" = "acme.sh" ]; then CERT_ROOT=/etc/softosites/certs; else CERT_ROOT=/etc/letsencrypt/live; fi
fi

log() { printf '[softosites-nginx] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
say_dry() { printf 'DRY-RUN: %s\n' "$*"; }
is_dry() { [ "$DRY_RUN" = "1" ]; }

# Lowercase hostname made of letters, digits, hyphens and dots; at least one dot; labels 1-63; total <= 253;
# not an IP address. Only validated names ever reach a template or a command.
valid_domain() {
  local d="$1"
  [ "${#d}" -le 253 ] || return 1
  [[ "$d" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
  [[ "$d" =~ ^[0-9.]+$ ]] && return 1
  return 0
}

# The platform's own names are never customer domains, whatever the caller says
domain_allowed() {
  local d="$1"
  [ -n "$ROOT_HOST" ] || return 0
  [ "$d" = "$ROOT_HOST" ] && return 1
  [[ "$d" == *".$ROOT_HOST" ]] && return 1
  return 0
}

conf_path() { printf '%s/softosites-%s.conf' "$CONF_DIR" "$1"; }
cert_dir() { printf '%s/%s' "$CERT_ROOT" "$1"; }
cert_exists() { [ -s "$(cert_dir "$1")/fullchain.pem" ] && [ -s "$(cert_dir "$1")/privkey.pem" ]; }

# render <template> KEY=VALUE...   (tokens are @@KEY@@; values were validated before; only install-base passes a
# multi-line value, the generated /api/softochain/ location)
render() {
  local tpl="$1"; shift
  local out kv
  out="$(cat "$tpl")"
  for kv in "$@"; do
    out="${out//@@${kv%%=*}@@/${kv#*=}}"
  done
  printf '%s\n' "$out"
}

take_lock() {
  is_dry && return 0
  # A child script started by sync runs under its parent's lock: taking it again would wait on itself.
  [ "${SOSN_LOCK_HELD:-}" = "$LOCK_FILE" ] && return 0
  command -v flock >/dev/null 2>&1 || { log "flock not found: running without a lock"; return 0; }
  mkdir -p "$(dirname "$LOCK_FILE")" 2>/dev/null || true
  exec 9>"$LOCK_FILE" || die "cannot open lock $LOCK_FILE"
  flock -w 120 9 || die "another softosites nginx script holds the lock"
  export SOSN_LOCK_HELD="$LOCK_FILE"
}

nginx_test() { local -a c; read -r -a c <<<"$NGINX_TEST_CMD"; "${c[@]}" >&2; }
nginx_reload() { local -a c; read -r -a c <<<"$RELOAD_CMD"; "${c[@]}" >&2; }

# The shared proxy-header include. Written once; rewritten only when its content changed.
ensure_proxy_snippet() {
  local want; want="$(cat "$TEMPLATE_DIR/proxy.inc.template")"
  if [ -f "$PROXY_SNIPPET" ] && [ "$(cat "$PROXY_SNIPPET")" = "$want" ]; then return 0; fi
  if is_dry; then say_dry "write $PROXY_SNIPPET"; return 0; fi
  mkdir -p "$(dirname "$PROXY_SNIPPET")"
  printf '%s\n' "$want" >"$PROXY_SNIPPET"
}

# The storefront microcache: its http-level part (cache zone, maps) in conf.d and the include for `location /`.
# Written before any server block that uses them; rewritten only when their content changed.
ensure_cache_files() {
  local want conf="$CONF_DIR/softosites-00-cache.conf"
  [[ "$CACHE_DIR" =~ ^/[A-Za-z0-9/._-]+$ ]] || die "CACHE_DIR must be an absolute path of letters, digits, / . _ -"
  [[ "$CACHE_MAX_SIZE" =~ ^[0-9]+[kmg]?$ ]] || die "CACHE_MAX_SIZE must look like 1g or 500m"
  want="$(render "$TEMPLATE_DIR/storefront-cache.inc.template")"
  if ! [ -f "$CACHE_SNIPPET" ] || [ "$(cat "$CACHE_SNIPPET")" != "$want" ]; then
    if is_dry; then say_dry "write $CACHE_SNIPPET"; else mkdir -p "$(dirname "$CACHE_SNIPPET")"; printf '%s\n' "$want" >"$CACHE_SNIPPET"; fi
  fi
  want="$(render "$TEMPLATE_DIR/cache.conf.template" "CACHE_DIR=$CACHE_DIR" "CACHE_MAX_SIZE=$CACHE_MAX_SIZE")"
  if ! [ -f "$conf" ] || [ "$(cat "$conf")" != "$want" ]; then
    if is_dry; then say_dry "write $conf"; else mkdir -p "$CONF_DIR" "$CACHE_DIR" 2>/dev/null || true; printf '%s\n' "$want" >"$conf"; fi
  fi
}

# The shop-subdomain include (needs APP_HOST). Rewritten only when its content changed.
ensure_shop_locations() {
  local want
  [ -s "$TEMPLATE_DIR/shop-locations.inc.template" ] || die "missing $TEMPLATE_DIR/shop-locations.inc.template"
  want="$(render "$TEMPLATE_DIR/shop-locations.inc.template" "APP_HOST=$APP_HOST" "ADMIN_UPSTREAM=$ADMIN_UPSTREAM" \
    "STOREFRONT_UPSTREAM=$STOREFRONT_UPSTREAM" "PROXY_SNIPPET=$PROXY_SNIPPET" "CACHE_SNIPPET=$CACHE_SNIPPET")"
  grep -q 'location /' <<<"$want" || die "rendered $SHOP_LOCATIONS has no location block: refusing to write it"
  if [ -f "$SHOP_LOCATIONS" ] && [ "$(cat "$SHOP_LOCATIONS")" = "$want" ]; then return 0; fi
  if is_dry; then say_dry "write $SHOP_LOCATIONS"; return 0; fi
  mkdir -p "$(dirname "$SHOP_LOCATIONS")"
  printf '%s\n' "$want" >"$SHOP_LOCATIONS.new" && mv -f "$SHOP_LOCATIONS.new" "$SHOP_LOCATIONS"
  SHOP_LOCATIONS_CHANGED=1
}

# install_conf <path> <file with new content>
# Atomic write, `nginx -t`, reload. On ANY failure the previous file (or its absence) is restored and the config is
# re-tested, so a bad block can never stay behind. Returns 0 only when the new content is live.
install_conf() {
  local path="$1" new="$2" bak="" tmp
  if is_dry; then
    say_dry "write $path ($(wc -l <"$new" | tr -d ' ') lines), run: $NGINX_TEST_CMD, then: $RELOAD_CMD"
    return 0
  fi
  tmp="$(dirname "$path")/.$(basename "$path").new"
  cp "$new" "$tmp"
  if [ -e "$path" ]; then bak="$(dirname "$path")/.$(basename "$path").bak"; cp -p "$path" "$bak"; fi
  mv -f "$tmp" "$path"
  if ! nginx_test; then
    log "nginx -t failed for $path: rolling back"
    rollback_conf "$path" "$bak"
    return 1
  fi
  if ! nginx_reload; then
    log "reload failed for $path: rolling back"
    rollback_conf "$path" "$bak"
    return 1
  fi
  [ -n "$bak" ] && rm -f "$bak"
  return 0
}

rollback_conf() {
  local path="$1" bak="$2"
  if [ -n "$bak" ] && [ -e "$bak" ]; then mv -f "$bak" "$path"; else rm -f "$path"; fi
  nginx_test || log "WARNING: nginx -t still failing after rollback; check by hand"
  nginx_reload || log "WARNING: reload after rollback failed"
}

# remove_conf <path>: delete, test, reload; restore on failure
remove_conf() {
  local path="$1" bak
  [ -e "$path" ] || return 0
  if is_dry; then say_dry "remove $path, run: $NGINX_TEST_CMD, then: $RELOAD_CMD"; return 0; fi
  bak="$(dirname "$path")/.$(basename "$path").bak"
  mv -f "$path" "$bak"
  if ! nginx_test || ! nginx_reload; then
    log "nginx refused the removal of $path: restoring it"
    mv -f "$bak" "$path"
    nginx_test || true
    return 1
  fi
  rm -f "$bak"
}
