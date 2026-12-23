#!/bin/bash
# Installs (or with --revert removes) the SoftoChain AI Builder hook in Hestia's WordPress installer.
# Idempotent: running it again changes nothing. Hestia upgrades overwrite WordPressSetup.php, so run this again after
# every Hestia upgrade (`./apply-hestia-hook.sh --check` says whether the hook is in place).
#   apply-hestia-hook.sh [--check|--revert]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
F=/usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php
BIN=/usr/local/hestia/bin/v-softo-wp-addon
DIR=/usr/local/softochain/wp
BK=/root/backups/softochain-wp-hook
PHP=/usr/local/hestia/php/bin/php
mode="${1:-apply}"

has_hook() { grep -q 'SOFTOCHAIN-AI-BUILDER-HOOK BEGIN' "$F"; }

case "$mode" in
--check)
  has_hook && echo "hook: present" || echo "hook: MISSING"
  [ -x "$BIN" ] && echo "helper: present" || echo "helper: MISSING"
  [ -f "$DIR/softochain-ai-builder.zip" ] && echo "zip: $(sha256sum "$DIR/softochain-ai-builder.zip" | cut -c1-16)" || echo "zip: MISSING"
  [ -e "$DIR/disabled" ] && echo "kill switch: ON (new sites do not get the plugin)" || echo "kill switch: off"
  exit 0;;
--revert)
  if has_hook; then
    mkdir -p "$BK"; cp -p "$F" "$BK/WordPressSetup.php.before-revert.$(date +%Y%m%d%H%M%S)"
    $PHP -r '$f=$argv[1]; $s=file_get_contents($f); $n=preg_replace("/\n        \/\/ SOFTOCHAIN-AI-BUILDER-HOOK BEGIN.*?SOFTOCHAIN-AI-BUILDER-HOOK END\n/s", "\n", $s, 1, $c); if ($c!==1) exit(2); file_put_contents($f,$n);' "$F"
    $PHP -l "$F" >/dev/null
    echo "hook removed"
  else
    echo "hook not present"
  fi
  exit 0;;
apply) ;;
*) echo "usage: $0 [--check|--revert]" >&2; exit 1;;
esac

install -d -m 0755 "$DIR" "$BK"
install -m 0644 "$HERE/softochain-ai-builder-activate.php" "$DIR/softochain-ai-builder-activate.php"
[ -f "$HERE/softochain-ai-builder.zip" ] && install -m 0644 "$HERE/softochain-ai-builder.zip" "$DIR/softochain-ai-builder.zip"
[ -f "$DIR/softochain-ai-builder.zip" ] || { echo "put softochain-ai-builder.zip next to this script first" >&2; exit 1; }
install -m 0755 -o root -g root "$HERE/v-softo-wp-addon" "$BIN"

if has_hook; then
  echo "hook already present"; exit 0
fi
ORIG="$BK/WordPressSetup.php.orig.$(md5sum "$F" | cut -c1-8)"
cp -p "$F" "$ORIG"
$PHP -r '
$f = $argv[1];
$s = file_get_contents($f);
$anchor = "                // Do not block the installation if the language pack fails\n            }\n        }\n";
if (substr_count($s, $anchor) !== 1) { fwrite(STDERR, "anchor not found: Hestia changed WordPressSetup.php, patch by hand\n"); exit(2); }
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
file_put_contents($f, str_replace($anchor, $hook . "\n", $s));
' "$F"
if ! $PHP -l "$F" >/dev/null; then
  cp -p "$ORIG" "$F"
  echo "syntax check failed, original restored" >&2; exit 1
fi
echo "hook installed"
