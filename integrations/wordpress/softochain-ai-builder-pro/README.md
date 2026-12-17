# SoftoChain AI Builder Pro (add-on)

Add-on for the free **SoftoChain AI Builder** plugin (needs it active). Not for WordPress.org: it contains Power Mode (run PHP / WP-CLI / SQL / write files), which the directory does not allow.

## What it adds
- **Power Mode abilities** (MCP): `power-run-php`, `power-run-wp-cli`, `power-db-query`, `power-read-file`, `power-list-dir`, `power-write-file`, `power-delete-file`. Every step is saved first (files, and database tables) and shows on the free plugin's History tab with Undo / Restore.
- **Plugin generator**: `generate-plugin`, `list-generated-plugins`, `set-generated-plugin`, `delete-generated-plugin`. Generated plugins live in `wp-content/softochain-generated/<slug>/` with a `manifest.json`, are listed in **AI Site Builder → Pro: Power Mode**, and are switched off automatically if they crash.
- **Safety guard** (must-use file `0-softochain-aib-guard.php`): if a change made by an agent causes a fatal error, the guard puts the saved files back (or switches the failing generated plugin off) so the next request works. A private **recovery link** restores everything agents changed in the last 2 days even when you cannot log in.
- **Page builders**: Elementor (implemented and tested), Bricks (implemented, NOT tested against a real Bricks install), Oxygen / Breakdance / Beaver Builder (stubs, return "not implemented").
- **Licence / trial**: a signed key (Ed25519, verified offline). Hosting customers get Bricks and Elementor free for 1 month: the trial-issuing endpoint on softochain.com is a stub (`softochain_aibp_request_trial` filter); keys can be issued with `bin/issue-token.php`.

## Power Mode on/off
On by default for the site owner (administrators with `manage_options`); switch it off under **AI Site Builder → Pro: Power Mode**. Power abilities register only while this add-on is active and licensed.

## Known limits
- Automatic rollback by the guard restores **files**; database changes are undone with Undo / Restore on the History tab.
- `run-php` / `run-wp-cli` save the whole database before running (tables over the size cap are refused) and watch plugin, theme and mu-plugin code; edits elsewhere must be declared in `touch_files`.
- Sodium is required for licence checks (WordPress ships a polyfill).
