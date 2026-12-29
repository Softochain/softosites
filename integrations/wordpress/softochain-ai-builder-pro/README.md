# SoftoChain AI Builder Pro (add-on)

Add-on for the free **SoftoChain AI Builder** plugin (needs it active). Not for WordPress.org: it contains Power Mode (run PHP / WP-CLI / SQL / write files), which the directory does not allow.

## What it adds
- **Power Mode abilities** (MCP): `power-run-php`, `power-run-wp-cli`, `power-db-query`, `power-read-file`, `power-list-dir`, `power-write-file`, `power-delete-file`. Every step is saved first (files, and database tables) and shows on the free plugin's History tab with Undo / Restore.
- **Plugin generator**: `generate-plugin`, `list-generated-plugins`, `set-generated-plugin`, `delete-generated-plugin`. Generated plugins live in `wp-content/softochain-generated/<slug>/` with a `manifest.json`, are listed in **AI Site Builder → Pro: Power Mode**, and are switched off automatically if they crash.
- **Safety guard** (must-use file `0-softochain-aib-guard.php`): if a change made by an agent causes a fatal error, the guard puts the saved files back (or switches the failing generated plugin off) so the next request works. A private **recovery link** restores everything agents changed in the last 2 days even when you cannot log in.
- **Page builders**: Elementor (implemented and tested), Bricks (implemented, NOT tested against a real Bricks install), Oxygen / Breakdance / Beaver Builder (stubs, return "not implemented").
- **Licence / trial**: a signed key (Ed25519, verified offline). Hosting customers get Bricks and Elementor free for 1 month: the trial-issuing endpoint on softochain.com is a stub (`softochain_aibp_request_trial` filter); keys can be issued with `php bin/issue-token.php <private-key-file|env|env:VAR_NAME> <tier:trial|pro> <features,comma> <days:1-3650> <site-host-or-url> [note]`. Define `SOFTOCHAIN_AIBP_PUBLIC_KEY` (canonical base64 32-byte Ed25519 public key) in production — malformed or empty overrides fail closed, and the Pro admin screen displays a warning banner while the default development public key is active.

## Power Mode on/off (security model)
- **Off by default**, even with a licence. To switch it on, an administrator opens **AI Site Builder → Pro: Power Mode**, ticks *On* and types `ENABLE POWER MODE`. Settings saved before 1.1 that said "on" are ignored until this is done again.
- **Dedicated capability** `softochain_aibp_power`. Single site: administrators on the Power Mode allow-list (the admin who switched it on, plus usernames they add), or a user/role granted the capability with a role manager. Multisite: super admins only, and the network also needs `define( 'SOFTOCHAIN_AIBP_ALLOW_POWER_MULTISITE', true );` in `wp-config.php`. Subsite admins can never run Power tools.
- **wp-config switches** that force it off: `SOFTOCHAIN_AIBP_DISABLE_POWER`, `DISALLOW_FILE_MODS`, `DISALLOW_FILE_EDIT`. While off or blocked, Power tools are not even listed to agents and generated plugins are not loaded.
- **Audit log**: every Power tool call (allowed or refused) and every on/off switch is logged with user, time, IP, tool, a SHA-256 prefix and a short redacted preview of the code/command/SQL (option `softochain_aibp_power_audit`, last 200, shown on the Power Mode screen). Hook `softochain_aibp_power_audit` to forward rows to your own log.
- Admin forms use WordPress nonces; agents reach the tools only through the scoped SoftoChain MCP Application Password (see the free plugin readme).
- Any admin may still list, turn off or delete generated plugins without the Power capability.

## Known limits
- Automatic rollback by the guard restores **files**; database changes are undone with Undo / Restore on the History tab.
- `run-php` / `run-wp-cli` save the whole database before running (tables over the size cap are refused) and watch plugin, theme and mu-plugin code; edits elsewhere must be declared in `touch_files`.
- Sodium is required for licence checks (WordPress ships a polyfill).
