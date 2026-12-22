# SoftoChain AI Builder - verification report

Plugin: `integrations/wordpress/softochain-ai-builder`. The release zip is rebuilt from that folder with `bin/package.sh`; no zip is kept in this folder (the old one still contained the removed `class-mcp-endpoint.php`).

## Current state (updated 2026-12-22, from the code)

- **MCP:** the plugin has no MCP endpoint of its own any more. Its tools are registered as WordPress Abilities (WordPress 6.9+) and served through the official WordPress MCP Adapter plugin (`includes/class-mcp-adapter.php`), which the site owner installs separately. The dedicated server is `/wp-json/softochain-mcp/server` (server id `softochain-ai-builder`); STDIO works through `wp mcp-adapter serve --server=softochain-ai-builder`.
- **Tools:** 12 without WooCommerce (`get-site-info`, `generate-site-plan`, `validate-site-plan`, `build-site`, `create-page`, `update-page`, `create-menu`, `create-pattern`, `add-media`, `history-list`, `history-undo`, `history-restore`), plus 11 `woo-*` tools when WooCommerce is active (23 in total). The Pro add-on adds its own tools through the `softochain_aib_tools` filter.
- **Agent credentials:** Application Passwords created on the Connect AI agent screen are scoped to the MCP server route; they are refused on other REST routes and on XML-RPC.
- **Risky Woo actions:** payment instructions, coupons above a threshold and price removal return a preview and a one-time confirm token first.
- **Pro:** builders other than Gutenberg come from the separate Pro add-on through filters. The free plugin has no locked, trial or upsell-gated code.
- **Adapter install:** the plugin no longer installs the MCP Adapter; the Connect screen links to its WordPress.org page and can only activate an adapter that is already installed.

## Verification run of 2026-12-17 (historical)

These results are from the earlier build and have not been re-run after the changes above.

**Test method:** real WordPress 7.2 on PHP 8.3 built-in server + SQLite (sqlite-database-integration) + WP-CLI, block theme Twenty Twenty-Five. Not Docker/MySQL.

| Check | Result |
|---|---|
| `php -l` on all files | clean |
| PHPCS (WordPress standard) | 0 errors, 4 warnings (reserved param name `$class` x2, unused param, function call in for) |
| PHPUnit (real WP, `vendor/bin/phpunit`) | OK: 36 tests, 155 assertions (plan validator, block builder/sanitizer, providers with mocked HTTP, crypto/settings/limits/capabilities, Abilities) |
| WP-CLI install + activate | OK |
| Wizard in browser (Mock provider) | form -> plan review -> `wizard-review.png` |
| REST: generate plan -> build site | 4 pages, 1 post, nav menu, 8 patterns, colours, home page set; rebuild is idempotent (same IDs) |
| Gutenberg editor validation | home (47 blocks), about, contact, post opened in the real editor: 0 invalid blocks, 0 recovery warnings |
| Front end | `home-desktop.png`, `home-phone-390px.png` (390px iframe emulation, not a real phone) |
| Bangla plan + `bn_BD` translation | plan built; .mo loads |
| MCP | tested then against the old built-in endpoint (since removed). The MCP Adapter route has not been re-verified in this report. |
| Clean install from zip | uninstall removed options, zip install + activate + REST OK |
| mu-plugin mode | loads, REST works |
| Novamira coexistence | see `novamira-evaluation.md` |

Not verified: any real provider (OpenAI/Claude/Gemini/custom) - no API key available, only mocked HTTP in tests; streaming (not implemented); SoftoChain hosted AI (sample-plan mode); Antigravity sign-in (honest 501 stub, no public API); Pro builders (separate add-on); Chrome/Firefox cross-browser; WordPress.org plugin-check tool.
