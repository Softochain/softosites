#!/usr/bin/env bash
# Render the platform block and a normal + a suspended customer block with dummy certificates, then run the REAL
# `nginx -t` on them in a throw-away nginx container (podman or docker). Changes nothing outside a temp folder.
# Needs: bash, openssl, podman or docker, and an nginx image (default docker.io/library/nginx:stable-alpine).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
engine="$(command -v podman || command -v docker || true)"; [ -n "$engine" ] || { echo "no podman/docker" >&2; exit 3; }
image="${NGINX_IMAGE:-docker.io/library/nginx:stable-alpine}"
root="$(mktemp -d)"; trap 'rm -rf "$root"' EXIT
mkdir -p "$root/conf.d" "$root/certs" "$root/log"
for d in apps.example.test shop.example.com late.example.com; do
  mkdir -p "$root/certs/$d"
  # relative file names: a Windows openssl does not understand Git Bash's /tmp paths
  (cd "$root/certs/$d" && MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$d" \
    -keyout privkey.pem -out fullchain.pem 2>/dev/null)
done
export CONF_DIR="$root/conf.d" CERT_ROOT="$root/certs" PROXY_SNIPPET="$root/proxy.inc" CACHE_SNIPPET="$root/cache.inc" CACHE_DIR=/tmp/softosites-cache ACME_WEBROOT="$root/web" \
       NGINX_TEST_CMD=true RELOAD_CMD=true LOCK_FILE="$root/lock" ROOT_HOST=apps.example.test
APP_HOST=apps.example.test PROVISION_ALLOW_IPS="127.0.0.1 ::1 192.0.2.10" "$here/softosites-install-base.sh"
"$here/softosites-domain-add.sh" shop.example.com
"$here/softosites-domain-add.sh" --suspended late.example.com
# Paths in the files are host paths; the container sees the folder as /t
sed -i "s#$root#/t#g" "$root"/conf.d/*.conf
cat >"$root/nginx.conf" <<'CONF'
events {}
http {
  include /t/conf.d/*.conf;
}
CONF
mount="$root"; command -v cygpath >/dev/null && mount="$(cygpath -m "$root")"
MSYS_NO_PATHCONV=1 "$engine" run --rm -v "$mount:/t:ro" "$image" nginx -t -c /t/nginx.conf
