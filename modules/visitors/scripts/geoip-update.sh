#!/bin/sh
# Downloads this month's DB-IP "IP to City Lite" database (free, CC BY 4.0) into data/geoip/dbip-city-lite.mmdb,
# atomically, keeping the previous file when anything fails. The running server notices the new file within a minute.
# Cron, monthly (DB-IP publishes on the 1st):   17 4 2 * *  cd /srv/softosites && sh modules/visitors/scripts/geoip-update.sh
# Override the target with VISITORS_GEOIP_DB. Needs curl and gzip.
set -eu
target="${VISITORS_GEOIP_DB:-data/geoip/dbip-city-lite.mmdb}"
dir="$(dirname "$target")"
mkdir -p "$dir"
tmp="$(mktemp "$dir/.dbip.XXXXXX")"
trap 'rm -f "$tmp" "$tmp.gz"' EXIT

fetch() {
  curl -fsSL --retry 3 --max-time 600 -o "$tmp.gz" "https://download.db-ip.com/free/dbip-city-lite-$1.mmdb.gz"
}
month="$(date -u +%Y-%m)"
# early in the month the new file may not be out yet: fall back to last month's
if ! fetch "$month"; then
  month="$(date -u -d "$(date -u +%Y-%m-01) -1 day" +%Y-%m 2>/dev/null || date -u -v-1m +%Y-%m)"
  fetch "$month"
fi
gzip -dc "$tmp.gz" > "$tmp"
# sanity: a real City Lite file is well over 50 MB and carries the MaxMind metadata marker
size="$(wc -c < "$tmp")"
if [ "$size" -lt 50000000 ] || ! grep -q "MaxMind.com" "$tmp"; then
  echo "geoip-update: downloaded file looks wrong ($size bytes), keeping the old one" >&2
  exit 1
fi
mv -f "$tmp" "$target"
echo "geoip-update: $target <- dbip-city-lite-$month ($size bytes)"
