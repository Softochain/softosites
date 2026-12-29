#!/bin/bash
# Installs (or with --ensure restores after Hestia upgrades, or with --revert removes)
# the SoftoChain AI Builder hook in Hestia's WordPress installer.
# Idempotent: running it again changes nothing. Hestia upgrades overwrite WordPressSetup.php,
# so keep /etc/cron.d/softochain-wp-hook active running --ensure daily.
#   apply-hestia-hook.sh [apply|--check|--ensure|--revert]
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

if [ "$#" -gt 1 ]; then
  echo "usage: $0 [apply|--check|--ensure|--revert]" >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
F=/usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php
BIN=/usr/local/hestia/bin/v-softo-wp-addon
DIR=/usr/local/softochain/wp
ACTIVATE="$DIR/softochain-ai-builder-activate.php"
ZIP="$DIR/softochain-ai-builder.zip"
BK=/root/backups/softochain-wp-hook
PHP=/usr/local/hestia/php/bin/php
LOCK=/run/softochain-wp-hook.lock
mode="${1:-apply}"

TMP=""
cleanup() {
  if [ -n "$TMP" ] && [ -e "$TMP" ]; then
    rm -f -- "$TMP"
  fi
}
trap cleanup EXIT

syslog() {
  logger -t softochain-wp-hook -- "$*" 2>/dev/null || true
}

fail() {
  local msg="$1"
  echo "$msg" >&2
  if [ "$mode" = "--ensure" ]; then
    syslog "ERROR: $msg"
  fi
  exit 1
}

acquire_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$LOCK"
    flock -w 30 9 || fail "could not acquire lock $LOCK"
  fi
}

hook_state() {
  if [ ! -f "$F" ] || [ -L "$F" ]; then
    echo "missing"
    return
  fi
  local begins ends
  begins="$(grep -c '^        // SOFTOCHAIN-AI-BUILDER-HOOK BEGIN' "$F" || true)"
  ends="$(grep -c '^        // SOFTOCHAIN-AI-BUILDER-HOOK END$' "$F" || true)"
  if [ "$begins" -eq 1 ] && [ "$ends" -eq 1 ]; then
    echo "present"
  elif [ "$begins" -eq 0 ] && [ "$ends" -eq 0 ]; then
    echo "missing"
  else
    echo "partial"
  fi
}

has_helper() {
  [ -f "$BIN" ] && [ ! -L "$BIN" ] && [ -x "$BIN" ]
}

has_activate() {
  [ -f "$ACTIVATE" ] && [ ! -L "$ACTIVATE" ]
}

has_zip() {
  [ -f "$ZIP" ] && [ ! -L "$ZIP" ]
}

reject_symlinks() {
  local p
  for p in "$DIR" "$BK" "$F" "$BIN" "$ACTIVATE" "$ZIP"; do
    if [ -L "$p" ]; then
      fail "refusing symlink at $p"
    fi
  done
}

apply_all() {
  local ensure_note="${1:-}"
  reject_symlinks
  [ -x "$PHP" ] || fail "hestia php missing: $PHP"
  [ -f "$F" ] || fail "WordPressSetup.php not found: $F"
  [ -f "$HERE/softochain-ai-builder-activate.php" ] && [ ! -L "$HERE/softochain-ai-builder-activate.php" ] \
    || fail "missing or unsafe source: $HERE/softochain-ai-builder-activate.php"
  [ -f "$HERE/v-softo-wp-addon" ] && [ ! -L "$HERE/v-softo-wp-addon" ] \
    || fail "missing or unsafe source: $HERE/v-softo-wp-addon"
  if [ -e "$HERE/softochain-ai-builder.zip" ] && { [ ! -f "$HERE/softochain-ai-builder.zip" ] || [ -L "$HERE/softochain-ai-builder.zip" ]; }; then
    fail "unsafe source: $HERE/softochain-ai-builder.zip"
  fi

  install -d -m 0755 -o root -g root "$DIR" "$BK"
  install -m 0644 -o root -g root "$HERE/softochain-ai-builder-activate.php" "$ACTIVATE"
  if [ -f "$HERE/softochain-ai-builder.zip" ]; then
    install -m 0644 -o root -g root "$HERE/softochain-ai-builder.zip" "$ZIP"
  fi
  [ -f "$ZIP" ] && [ ! -L "$ZIP" ] || fail "put softochain-ai-builder.zip next to this script first"
  install -m 0755 -o root -g root "$HERE/v-softo-wp-addon" "$BIN"

  local state
  state="$(hook_state)"
  if [ "$state" = "present" ]; then
    if [ -n "$ensure_note" ]; then
      syslog "re-applied ($ensure_note)"
      echo "re-applied: $ensure_note"
    else
      echo "hook already present"
    fi
    return 0
  fi
  if [ "$state" = "partial" ]; then
    fail "partial or duplicate hook markers in $F; inspect manually"
  fi

  local orig
  orig="$BK/WordPressSetup.php.orig.$(md5sum -- "$F" | cut -c1-8)"
  [ ! -L "$orig" ] || fail "refusing symlink backup target: $orig"
  if [ ! -e "$orig" ]; then
    cp -p -- "$F" "$orig"
  fi

  TMP="$(mktemp "$(dirname "$F")/.WordPressSetup.php.tmp.XXXXXX")"
  "$PHP" -r '
$in = $argv[1];
$out = $argv[2];
$s = file_get_contents($in);
if ($s === false) { fwrite(STDERR, "failed to read WordPressSetup.php\n"); exit(2); }
$anchor = "                // Do not block the installation if the language pack fails\n            }\n        }\n";
if (substr_count($s, $anchor) !== 1) {
    fwrite(STDERR, "anchor not found: Hestia changed WordPressSetup.php, patch by hand\n");
    exit(2);
}
$hook = $anchor . <<<'"'"'PHPHOOK'"'"'

        // SOFTOCHAIN-AI-BUILDER-HOOK BEGIN (added by SoftoChain; re-apply after Hestia upgrades: apply-hestia-hook.sh)
        // Adds the SoftoChain AI Builder plugin to the new site. Never blocks the WordPress install.
        try {
            $softoAddon = new \Symfony\Component\Process\Process([
                "/usr/bin/sudo",
                "/usr/local/hestia/bin/v-softo-wp-addon",
                $this->appcontext->user(),
                $target->getDocRoot(),
            ]);
            $softoAddon->setTimeout(120);
            $softoAddon->run();
        } catch (\Throwable) {
            // ignore: the site works without the plugin
        }
        // SOFTOCHAIN-AI-BUILDER-HOOK END
PHPHOOK;
$patched = str_replace($anchor, $hook . "\n", $s);
if (file_put_contents($out, $patched) === false) {
    fwrite(STDERR, "failed to write patched temp file\n");
    exit(2);
}
' "$F" "$TMP" || fail "failed to patch WordPressSetup.php (backup at $orig)"

  chmod --reference="$F" -- "$TMP"
  chown --reference="$F" -- "$TMP"
  if ! "$PHP" -l "$TMP" >/dev/null; then
    fail "syntax check failed; $F unchanged (backup at $orig)"
  fi
  mv -f -- "$TMP" "$F"
  TMP=""

  if [ -n "$ensure_note" ]; then
    syslog "re-applied ($ensure_note)"
    echo "re-applied: $ensure_note"
  else
    echo "hook installed"
  fi
}

case "$mode" in
--check)
  state="$(hook_state)"
  case "$state" in
    present) echo "hook: present" ;;
    partial) echo "hook: PARTIAL" ;;
    *) echo "hook: MISSING" ;;
  esac
  has_helper && echo "helper: present" || echo "helper: MISSING"
  has_activate && echo "activate: present" || echo "activate: MISSING"
  has_zip && echo "zip: $(sha256sum -- "$ZIP" | cut -c1-16)" || echo "zip: MISSING"
  [ -e "$DIR/disabled" ] && echo "kill switch: ON (new sites do not get the plugin)" || echo "kill switch: off"
  exit 0
  ;;
--ensure)
  state="$(hook_state)"
  missing=()
  [ "$state" = "present" ] || missing+=("hook")
  has_helper || missing+=("helper")
  has_activate || missing+=("activate")
  has_zip || missing+=("zip")
  if [ "${#missing[@]}" -eq 0 ]; then
    exit 0
  fi
  if [ "$state" = "partial" ]; then
    fail "partial or duplicate hook markers in $F; inspect manually"
  fi
  acquire_lock
  # Re-check after taking the lock in case another run just finished
  state="$(hook_state)"
  missing=()
  [ "$state" = "present" ] || missing+=("hook")
  has_helper || missing+=("helper")
  has_activate || missing+=("activate")
  has_zip || missing+=("zip")
  if [ "${#missing[@]}" -eq 0 ]; then
    exit 0
  fi
  if [ "$state" = "partial" ]; then
    fail "partial or duplicate hook markers in $F; inspect manually"
  fi
  syslog "missing: ${missing[*]}; re-applying"
  apply_all "${missing[*]}"
  exit 0
  ;;
--revert)
  acquire_lock
  reject_symlinks
  [ -x "$PHP" ] || fail "hestia php missing: $PHP"
  state="$(hook_state)"
  if [ "$state" = "present" ]; then
    install -d -m 0755 -o root -g root "$BK"
    bk_file="$BK/WordPressSetup.php.before-revert.$(date +%Y%m%d%H%M%S)"
    [ ! -L "$bk_file" ] || fail "refusing symlink backup target: $bk_file"
    cp -p -- "$F" "$bk_file"
    TMP="$(mktemp "$(dirname "$F")/.WordPressSetup.php.tmp.XXXXXX")"
    "$PHP" -r '
$in = $argv[1];
$out = $argv[2];
$s = file_get_contents($in);
if ($s === false) { exit(2); }
$n = preg_replace("/\n{1,2}        \/\/ SOFTOCHAIN-AI-BUILDER-HOOK BEGIN.*?SOFTOCHAIN-AI-BUILDER-HOOK END\n/s", "\n", $s, 1, $c);
if ($c !== 1 || $n === null) { exit(2); }
if (file_put_contents($out, $n) === false) { exit(2); }
' "$F" "$TMP" || fail "failed to remove hook block (backup at $bk_file)"
    chmod --reference="$F" -- "$TMP"
    chown --reference="$F" -- "$TMP"
    if ! "$PHP" -l "$TMP" >/dev/null; then
      fail "syntax check failed on revert; $F unchanged (backup at $bk_file)"
    fi
    mv -f -- "$TMP" "$F"
    TMP=""
    echo "hook removed"
  elif [ "$state" = "partial" ]; then
    fail "partial or duplicate hook markers in $F; inspect manually"
  else
    echo "hook not present"
  fi
  exit 0
  ;;
apply)
  acquire_lock
  apply_all
  exit 0
  ;;
*)
  echo "usage: $0 [apply|--check|--ensure|--revert]" >&2
  exit 1
  ;;
esac
