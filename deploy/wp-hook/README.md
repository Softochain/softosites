# SoftoChain AI Builder — Hestia WordPress Hook & Daily Re-apply Cron

Reproducible copy of the hook deployed on `sc-pay` (`156.67.26.202`, HestiaCP `1.10.11`) that automatically installs SoftoChain AI Builder on **new** WordPress sites created via HestiaCP or SC Panel.

**Paying customers' existing sites are never modified.** `v-softo-wp-addon` only runs inside Hestia's `WordPressSetup.php` installer during a new WordPress installation.

*(Note: `deploy/hestia-wp-hook/` holds the original 2026-12-23 snapshot; `deploy/wp-hook/` adds `--ensure`, symlink/ownership hardening, atomic writes, and `/etc/cron.d/softochain-wp-hook`.)*

## Files

| File | Server destination | Mode | Purpose |
| --- | --- | --- | --- |
| `apply-hestia-hook.sh` | `/root/softochain-wp-hook/apply-hestia-hook.sh` | `0755 root:root` | Installs, checks, self-heals (`--ensure`), or reverts the hook in `WordPressSetup.php` |
| `v-softo-wp-addon` | `/usr/local/hestia/bin/v-softo-wp-addon` | `0755 root:root` | Root-invoked helper (via `hestiaweb` sudoers) that unzips the plugin as the hosting user and activates it |
| `softochain-ai-builder-activate.php` | `/usr/local/softochain/wp/softochain-ai-builder-activate.php` | `0644 root:root` | One-shot mu-plugin fallback when WordPress is not yet DB-installed at hook time; deletes itself after running |
| `softochain-wp-hook.cron` | `/etc/cron.d/softochain-wp-hook` | `0644 root:root` | Daily `04:17` cron running `apply-hestia-hook.sh --ensure` |
| `softochain-ai-builder.zip` | `/root/softochain-wp-hook/` and `/usr/local/softochain/wp/` | `0644 root:root` | Gitignored built plugin archive (verify SHA-256 before swapping) |

## Security hardening vs. 2026-12-23 live scripts

- `apply-hestia-hook.sh`:
  - Adds `--ensure` (checks `hook`, `helper`, `activate`, and `zip`; silent no-op `exit 0` when healthy; re-applies cleanly and logs to syslog tag `softochain-wp-hook` when missing or on error).
  - Refuses symlinks on target directories/files, refuses partial/duplicate markers instead of double-patching, validates with `/usr/local/hestia/php/bin/php -l` on a temp file, and replaces `WordPressSetup.php` atomically via `mv -f` (also on `--revert`).
  - Uses `flock` on `/run/softochain-wp-hook.lock` for mutating modes and sets explicit `PATH`.
- `v-softo-wp-addon`:
  - Rejects extra arguments, `root`, UID `< 1000`, `..`, and non-Hestia users (checks `/usr/local/hestia/data/users/<user>`).
  - Strictly validates `docroot` is non-symlink, owned by `<user>`, and resolves under `<real_home>/web/<single-domain>/public_html(/.*)?`.
  - Rejects symlinks on `wp-content`, `plugins`, `plugins/softochain-ai-builder`, `mu-plugins`, `mu-plugins/softochain-ai-builder-activate.php`, and extracted main plugin file.
  - Verifies `softochain-ai-builder.zip` and `softochain-ai-builder-activate.php` are non-symlink, `root`-owned, and not group/world writable.
  - Drops privileges via `sudo -u "$user" -H --` for `mkdir`, `unzip -q -n --`, `cp --`, `wp`, and `rm -f --` (the 2026-12-23 version ran `rm -f` as `root`).

## Install / Update (as `root` on `sc-pay`)

Do **not** delete or overwrite `/root/softochain-wp-hook/softochain-ai-builder.zip` unless deploying a newly built, verified plugin archive.

```bash
# 1. Back up current live files first
BK="/root/backups/wp-hook-$(date +%Y%m%d%H%M%S)"
mkdir -p "$BK"
cp -a /root/softochain-wp-hook "$BK/"
cp -p /usr/local/hestia/bin/v-softo-wp-addon "$BK/"
cp -p /usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php "$BK/"
[ -f /etc/cron.d/softochain-wp-hook ] && cp -p /etc/cron.d/softochain-wp-hook "$BK/"

# 2. Copy updated files (preserving existing softochain-ai-builder.zip unless intentionally replaced)
install -d -m 0755 -o root -g root /root/softochain-wp-hook
install -m 0755 -o root -g root apply-hestia-hook.sh /root/softochain-wp-hook/apply-hestia-hook.sh
install -m 0644 -o root -g root v-softo-wp-addon /root/softochain-wp-hook/v-softo-wp-addon
install -m 0644 -o root -g root softochain-ai-builder-activate.php /root/softochain-wp-hook/softochain-ai-builder-activate.php
# Optional when shipping a new verified zip:
# install -m 0644 -o root -g root softochain-ai-builder.zip /root/softochain-wp-hook/softochain-ai-builder.zip

# 3. Apply and install daily cron
/root/softochain-wp-hook/apply-hestia-hook.sh
install -m 0644 -o root -g root softochain-wp-hook.cron /etc/cron.d/softochain-wp-hook
```

## Operations

```bash
# Inspect status (read-only; prints hook, helper, activate, zip sha256 prefix, kill switch)
/root/softochain-wp-hook/apply-hestia-hook.sh --check

# Self-heal (silent exit 0 when healthy; logs to syslog tag softochain-wp-hook on repair or error)
/root/softochain-wp-hook/apply-hestia-hook.sh --ensure

# Kill switch: stop new installs from receiving the plugin without removing the hook or cron
touch /usr/local/softochain/wp/disabled
# Re-enable:
# rm /usr/local/softochain/wp/disabled

# Revert the hook block in WordPressSetup.php (keeps a timestamped backup in /root/backups/softochain-wp-hook/)
# Note: disable /etc/cron.d/softochain-wp-hook too, otherwise the next daily --ensure run will re-apply it.
/root/softochain-wp-hook/apply-hestia-hook.sh --revert
```

## Rollback

Restore from the dated backup created in step 1 (no deletions required; move aside instead):

```bash
cp -p "$BK/WordPressSetup.php" /usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php
cp -p "$BK/v-softo-wp-addon" /usr/local/hestia/bin/v-softo-wp-addon
/usr/local/hestia/php/bin/php -l /usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php
mv /etc/cron.d/softochain-wp-hook "$BK/softochain-wp-hook.cron.disabled"
```

Pre-existing original backups on `sc-pay`:
- `/root/backups/softochain-wp-hook/WordPressSetup.php.orig.85c1bc11` (md5 `85c1bc11f5a81547e01a64d50715bc75`)
- `/root/backups/softosites-wp-hook-20261223/` (`WordPressSetup.php` and `v-jade-qi-install`)

## `wp-test.softochain.com` Snapshot (read-only inspection, 2026-12-29)

Used strictly as a staging/test target (do **not** test on paying customers' sites).

- **Owner / Path:** `softoboss` (`uid=1003`, home `/home/softoboss`), `/home/softoboss/web/wp-test.softochain.com/public_html/` (`751 softoboss:www-data`).
- **PHP:** FPM pool `/etc/php/8.4/fpm/pool.d/wp-test.softochain.com.conf` (`PHP 8.4.29`, socket `/run/php/php8.4-fpm-wp-test.softochain.com.sock`). Note: Hestia CLI PHP is `8.5.14`.
- **WordPress:** `7.1.3` (`wp-includes/version.php`), `wp-config.php` (`644 softoboss:softoboss`).
- **Plugins / Themes currently on disk:**
  - Plugins: `akismet`, `hello.php` (`softochain-ai-builder` not yet installed; no `mu-plugins/` dir).
  - Themes: `twentytwentyfive`, `twentytwentyfour`, `twentytwentythree`.
- **Current gaps (must be completed before live HTTP end-to-end testing):**
  - `wp-config.php` still has placeholder `DB_NAME='database_name_here'` / `DB_USER='username_here'`; no `wp-test` database exists in MariaDB or `softoboss/db.conf`.
  - No public DNS record (`getent hosts wp-test.softochain.com` failed).
  - Hestia `SSL='no'` (`LETSENCRYPT='yes'`, no `ssl/` dir yet).
  - HTTP with `Host: wp-test.softochain.com` against `156.67.26.202` returns `500` (`Database Error`). HTTPS `--resolve` hits the SoftoSites fallback (`Site not found`).
  - `wp-config.php` is mode `0644`; consider tightening to `0640` when configuring the test database.
- **Public plugin download:** `https://aisitebuilder.softochain.com/downloads/softochain-ai-builder.zip` returns HTTP `200` (existing live zip SHA-256 `3c1927d5da4dc3e3ff9662cb20958470800a97b68443efd0ca6783f667c77fff`, plugin header version `1.1.0`, 47 files).
