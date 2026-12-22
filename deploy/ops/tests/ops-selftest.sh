#!/usr/bin/env bash
# Self-test for the ops scripts with fake podman / rclone / curl / nginx / certbot (no containers, no network, no Drive).
# Proves the logic: retention, checksums, failure alerts, dry-run, restore verification, healthcheck state machine, cert hook.
# It does NOT prove a real pg_dump, a real Drive upload or a real certificate renewal (see docs/softochain/BACKUP-RESTORE.md).
#   bash deploy/ops/tests/ops-selftest.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ops="$(dirname "$here")"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
pass=0; failn=0
ok() { pass=$((pass + 1)); echo "ok   - $1"; }
no() { failn=$((failn + 1)); echo "FAIL - $1"; }
check() { local name="$1"; shift; if "$@"; then ok "$name"; else no "$name"; fi; }

mkdir -p "$T/bin" "$T/data" "$T/remote"
echo "uploaded-file" > "$T/data/file1.txt"; echo "secret" > "$T/data/shopnex-secret"
# fake container engine: `exec <ctr> sh -c ...` prints a pg_dump-looking archive; FAKE_DB_FAIL=1 prints an error instead
cat > "$T/bin/fakeengine" <<'X'
#!/usr/bin/env bash
case "$1" in
  exec) if [ "${FAKE_DB_FAIL:-0}" = 1 ]; then echo "pg_dump: error: connection refused" >&2; exit 1; fi; printf 'PGDMP\000fake-dump-%s' "$RANDOM" ;;
  *) exit 0 ;;
esac
X
# fake rclone: `sync SRC DEST` mirrors with rsync-like cp, records calls
cat > "$T/bin/fakerclone" <<'X'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_RCLONE_LOG"
if [ "$1" = sync ]; then d="$FAKE_REMOTE_ROOT/${3#*:}"; rm -rf "$d"; mkdir -p "$d"; cp -a "$2"/. "$d/"; fi
X
chmod +x "$T/bin/"*
export FAKE_RCLONE_LOG="$T/rclone.log" FAKE_REMOTE_ROOT="$T/remote"
alerts="$T/alerts.log"
cat > "$T/bin/fakecurl" <<'X'
#!/usr/bin/env bash
# health URLs answer by FAKE_STATUS_<n>; webhook POSTs are recorded
url=""; data=""; out=""
while [ $# -gt 0 ]; do case "$1" in -d) data="$2"; shift ;; -w) shift ;; -o|--max-time|-H) shift ;; -*) ;; *) url="$1" ;; esac; shift; done
if [ -n "$data" ]; then echo "$data" >> "$FAKE_ALERT_LOG"; exit 0; fi
case "$url" in
  *3001*) echo -n "${FAKE_ADMIN:-200}" ;;
  *4321*) echo -n "${FAKE_STORE:-200}" ;;
  *) echo -n "${FAKE_PUBLIC:-200}" ;;
esac
X
chmod +x "$T/bin/fakecurl"; export FAKE_ALERT_LOG="$alerts"

base_env() {
  export BACKUP_DIR="$T/backups" PG_CONTAINER=fakedb DATA_DIR="$T/data" CONTAINER_ENGINE="$T/bin/fakeengine" \
    RCLONE_REMOTE=gdrive RCLONE_PATH=softosites-backups RCLONE_BIN="$T/bin/fakerclone" STATE_DIR="$T/state" \
    ALERT_WEBHOOK_URL=http://alerts.invalid/hook HOST_LABEL=testhost CURL_BIN="$T/bin/fakecurl"
}
base_env
# alert() uses the real `curl`; route it to the fake one
mkdir -p "$T/pathbin"; ln -sf "$T/bin/fakecurl" "$T/pathbin/curl"; export PATH="$T/pathbin:$PATH"

# ── backup: first run ──
KEEP_DAILY=3 KEEP_WEEKLY=2 "$ops/softosites-backup.sh" >/dev/null 2>&1; rc=$?
check "backup exits 0" test $rc -eq 0
set1="$(ls "$T/backups/daily" | head -1)"
check "set has db.dump, data.tar.gz, SHA256SUMS, MANIFEST" test -s "$T/backups/daily/$set1/db.dump" -a -s "$T/backups/daily/$set1/data.tar.gz" -a -s "$T/backups/daily/$set1/SHA256SUMS" -a -s "$T/backups/daily/$set1/MANIFEST"
check "checksums verify" bash -c "cd '$T/backups/daily/$set1' && sha256sum -c SHA256SUMS >/dev/null"
check "data archive holds the secret file" bash -c "tar -tzf '$T/backups/daily/$set1/data.tar.gz' | grep -q shopnex-secret"
check "rclone sync was called with the configured remote" grep -q "sync $T/backups gdrive:softosites-backups" "$FAKE_RCLONE_LOG"
check "remote mirror has the set" test -d "$T/remote/softosites-backups/daily/$set1"
check "last-backup stamp written" test -s "$T/state/last-backup-ok"
check "env file not copied by default" test ! -e "$T/backups/daily/$set1/shopnex.env"

# ── retention: 10 old dailies and 5 old weeklies must be cut to 3 and 2 ──
for i in 01 02 03 04 05 06 07 08 09 10; do mkdir -p "$T/backups/daily/202501${i}T020000Z"; done
for i in 01 02 03 04 05; do mkdir -p "$T/backups/weekly/202501${i}T020000Z"; done
WEEKLY_DOW="$(date -u +%u)" KEEP_DAILY=3 KEEP_WEEKLY=2 "$ops/softosites-backup.sh" >/dev/null 2>&1
sleep 1; WEEKLY_DOW="$(date -u +%u)" KEEP_DAILY=3 KEEP_WEEKLY=2 "$ops/softosites-backup.sh" >/dev/null 2>&1
check "daily retention keeps 3" test "$(ls "$T/backups/daily" | wc -l)" -eq 3
check "weekly retention keeps 2" test "$(ls "$T/backups/weekly" | wc -l)" -eq 2
check "newest daily set survived pruning" test -d "$T/backups/daily/$(ls "$T/backups/daily" | tail -1)"
check "oldest fake set was pruned" test ! -d "$T/backups/daily/20250101T020000Z"
check "drive mirror follows the retention" test "$(ls "$T/remote/softosites-backups/daily" | wc -l)" -eq 3

# ── dry run changes nothing ──
before="$(ls "$T/backups/daily" | wc -l)"
DRY_RUN=1 KEEP_DAILY=1 "$ops/softosites-backup.sh" >/dev/null 2>&1
check "dry-run leaves sets untouched" test "$(ls "$T/backups/daily" | wc -l)" -eq "$before"

# ── failed dump: non-zero exit, alert sent, no new set, no stamp refresh ──
: > "$alerts"; stamp_before="$(cat "$T/state/last-backup-ok")"; n_before="$(ls "$T/backups/daily" | wc -l)"
FAKE_DB_FAIL=1 KEEP_DAILY=3 "$ops/softosites-backup.sh" >/dev/null 2>&1; rc=$?
check "failed dump exits non-zero" test $rc -ne 0
check "failed dump sends a webhook alert" grep -q "backup FAILED" "$alerts"
check "failed dump leaves no half-written set" bash -c "[ \"\$(ls '$T/backups/daily' | wc -l)\" -eq $n_before ] && ! ls -a '$T/backups/daily' | grep -q '^.tmp-'"
check "failed dump does not refresh the OK stamp" test "$(cat "$T/state/last-backup-ok")" = "$stamp_before"

# ── restore: verify passes on a good set, fails on a corrupted one ──
good="$T/backups/daily/$(ls "$T/backups/daily" | tail -1)"
check "restore --verify accepts a good set" bash -c "'$ops/softosites-restore.sh' '$good' --verify >/dev/null 2>&1"
cp -a "$good" "$T/backups/daily/20990101T000000Z"; echo x >> "$T/backups/daily/20990101T000000Z/db.dump"
check "restore --verify rejects a tampered set" bash -c "! '$ops/softosites-restore.sh' '$T/backups/daily/20990101T000000Z' --verify >/dev/null 2>&1"
check "live restore refuses without CONFIRM" bash -c "! '$ops/softosites-restore.sh' '$good' --apply >/dev/null 2>&1"
check "live restore with CONFIRM runs (dry)" bash -c "DRY_RUN=1 CONFIRM=$(basename "$good") '$ops/softosites-restore.sh' '$good' --apply >/dev/null 2>&1"

# ── healthcheck state machine ──
hc_env() { export CERT_HOSTS="" DISK_PATHS="$T" DISK_MAX_PERCENT=100 CHECK_BACKUP=1 BACKUP_MAX_AGE_HOURS=30 ALERT_REPEAT_MIN=180; }
hc_env; rm -rf "$T/state/healthcheck.state"; : > "$alerts"
"$ops/softosites-healthcheck.sh" >/dev/null 2>&1; check "healthcheck passes when everything is up" test $? -eq 0
FAKE_ADMIN=503 "$ops/softosites-healthcheck.sh" >/dev/null 2>&1; rc=$?
check "healthcheck fails (exit 1) when admin /healthz is 503" test $rc -eq 1
check "first failure alerts" test "$(grep -c FAILED "$alerts")" -eq 1
FAKE_ADMIN=503 "$ops/softosites-healthcheck.sh" >/dev/null 2>&1
check "ongoing failure does not re-alert inside the repeat window" test "$(grep -c FAILED "$alerts")" -eq 1
"$ops/softosites-healthcheck.sh" >/dev/null 2>&1
check "recovery sends one RECOVERED alert" test "$(grep -c RECOVERED "$alerts")" -eq 1
echo $(( $(date -u +%s) - 40*3600 )) > "$T/state/last-backup-ok"; rm -f "$T/state/healthcheck.state"; : > "$alerts"
"$ops/softosites-healthcheck.sh" >/dev/null 2>&1; rc=$?
check "stale backup is a failure" test $rc -eq 1
check "stale backup alert names the age" grep -q "last successful backup" "$alerts"
date -u +%s > "$T/state/last-backup-ok"
FAKE_STORE=502 FAKE_PUBLIC=000 "$ops/softosites-healthcheck.sh" >/dev/null 2>&1; check "storefront 502 / public unreachable fails" test $? -eq 1
if command -v openssl >/dev/null 2>&1; then
  mkdir -p "$T/certs/ok.example" "$T/certs/old.example"
  # Git Bash on Windows: a native openssl needs Windows paths and must not have "/CN=..." rewritten as a path
  wp() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
  for spec in ok.example:60 old.example:3; do
    h="${spec%%:*}"; d="${spec##*:}"
    MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -keyout "$(wp "$T/certs/$h/k")" -out "$(wp "$T/certs/$h/fullchain.pem")" -days "$d" -subj "/CN=$h" >/dev/null 2>&1
  done
  rm -f "$T/state/healthcheck.state"; CERT_ROOT="$T/certs" CERT_HOSTS="ok.example" "$ops/softosites-healthcheck.sh" >/dev/null 2>&1
  check "certificate valid for 60 days passes" test $? -eq 0
  rm -f "$T/state/healthcheck.state"; : > "$alerts"; CERT_ROOT="$T/certs" CERT_HOSTS="old.example" "$ops/softosites-healthcheck.sh" >/dev/null 2>&1; rc=$?
  check "certificate expiring in 3 days fails" test $rc -eq 1
  check "certificate alert is sent" grep -q "expires within" "$alerts"
fi

# ── certificate hook ──
cat > "$T/bin/nginx-ok" <<'X'
#!/bin/sh
echo "$@" >> "$FAKE_NGINX_LOG"
X
cat > "$T/bin/nginx-bad" <<'X'
#!/bin/sh
exit 1
X
chmod +x "$T/bin/nginx-ok" "$T/bin/nginx-bad"; export FAKE_NGINX_LOG="$T/nginx.log"; : > "$FAKE_NGINX_LOG"
: > "$alerts"
NGINX_TEST_CMD="$T/bin/nginx-ok -t" RELOAD_CMD="$T/bin/nginx-ok reload" RENEWED_LINEAGE=/x/shop.com "$ops/softosites-cert-hook.sh" >/dev/null 2>&1
check "cert hook tests then reloads nginx" bash -c "[ \"\$(cat '$FAKE_NGINX_LOG')\" = \"\$(printf -- '-t\nreload')\" ]"
: > "$alerts"; : > "$FAKE_NGINX_LOG"
NGINX_TEST_CMD="$T/bin/nginx-bad" RELOAD_CMD="$T/bin/nginx-ok reload" "$ops/softosites-cert-hook.sh" >/dev/null 2>&1; rc=$?
check "cert hook does not reload when nginx -t fails" test $rc -ne 0 -a ! -s "$FAKE_NGINX_LOG"
check "cert hook alerts when nginx -t fails" grep -q "config test FAILED" "$alerts"
: > "$alerts"
NGINX_TEST_CMD="$T/bin/nginx-ok -t" RELOAD_CMD="$T/bin/nginx-bad" "$ops/softosites-cert-hook.sh" >/dev/null 2>&1; rc=$?
check "cert hook alerts when reload fails" test $rc -ne 0 && grep -q "reload FAILED" "$alerts"
mkdir -p "$T/hooks"; printf '#!/bin/sh\n' > "$T/bin/systemctl"; chmod +x "$T/bin/systemctl"
HOOK_DIR="$T/hooks" "$ops/softosites-cert-hook.sh" --install >/dev/null 2>&1
check "--install writes an executable deploy hook" test -x "$T/hooks/softosites-reload.sh"
check "--check passes with hook + timer + nginx ok" env HOOK_DIR="$T/hooks" SYSTEMCTL_BIN="$T/bin/systemctl" NGINX_TEST_CMD="$T/bin/nginx-ok -t" "$ops/softosites-cert-hook.sh" --check
check "--check fails without the hook" bash -c "! HOOK_DIR='$T/nohooks' SYSTEMCTL_BIN='$T/bin/systemctl' NGINX_TEST_CMD='$T/bin/nginx-ok -t' '$ops/softosites-cert-hook.sh' --check >/dev/null 2>&1"
check "--check fails when nginx -t fails" bash -c "! HOOK_DIR='$T/hooks' SYSTEMCTL_BIN='$T/bin/systemctl' NGINX_TEST_CMD='$T/bin/nginx-bad' '$ops/softosites-cert-hook.sh' --check >/dev/null 2>&1"

echo; echo "passed: $pass  failed: $failn"
[ "$failn" -eq 0 ]
