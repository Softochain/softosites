# SoftoChain AI Builder - verification report (2026-12-17)

Plugin: `integrations/wordpress/softochain-ai-builder`. Zip: `softochain-ai-builder.zip` (this folder).

**Test method:** real WordPress 7.2 on PHP 8.3 built-in server + SQLite (sqlite-database-integration) + WP-CLI, block theme Twenty Twenty-Five. Not Docker/MySQL.

| Check | Result |
|---|---|
| `php -l` on all files | clean |
| PHPCS (WordPress standard) | 0 errors, 4 warnings (reserved param name `$class` x2, unused param, function call in for) |
| PHPUnit (real WP, `vendor/bin/phpunit`) | OK: 36 tests, 155 assertions (plan validator, block builder/sanitizer, providers with mocked HTTP, crypto/settings/limits/capabilities, MCP + Abilities) |
| WP-CLI install + activate | OK |
| Wizard in browser (Mock provider) | form -> plan review -> `wizard-review.png` |
| REST: generate plan -> build site | 4 pages, 1 post, nav menu, 8 patterns, colours, home page set; rebuild is idempotent (same IDs) |
| Gutenberg editor validation | home (47 blocks), about, contact, post opened in the real editor: 0 invalid blocks, 0 recovery warnings |
| Front end | `home-desktop.png`, `home-phone-390px.png` (390px iframe emulation, not a real phone) |
| Bangla plan + `bn_BD` translation | plan built; .mo loads |
| MCP endpoint | initialize, tools/list (9 tools), create_page OK, `core/html` rejected, anon 401, subscriber 403 |
| Clean install from zip | uninstall removed options, zip install + activate + REST OK |
| mu-plugin mode | loads, REST works |
| Novamira coexistence | see `novamira-evaluation.md` |

Not verified: any real provider (OpenAI/Claude/Gemini/custom) - no API key available, only mocked HTTP in tests; streaming (not implemented); SoftoChain hosted AI (mock); Antigravity sign-in (honest 501 stub, no public API); Pro builders (extension point + locked UI only); Chrome/Firefox cross-browser; WordPress.org plugin-check tool.
