# SoftoChain AI Builder - verification report

Plugin: `integrations/wordpress/softochain-ai-builder`. Release zip rebuilt from that folder with `bin/package.sh` (47 entries, 129,736 bytes, SHA-256 `b873200bb6e30bff6c0f98bc5cbd9115c395893626bea6326dd6d295434711b8`). Verified free of `class-mcp-endpoint.php`, `vendor/`, `tests/`, and secrets.

## Current state (updated 2026-12-29)

- **Hosted provider (`includes/providers/class-softochain-provider.php`, `includes/class-settings.php`):**
  - Default `softochain` endpoint changed to `https://aisitebuilder.softochain.com/api/builder` (plugin sends `POST {endpoint}/plan` with `Authorization: Bearer <token>` and `{system, prompt, site}`).
  - Default `gemini` model updated from `gemini-2.0-flash` to `gemini-3-flash-preview`.
  - Goes live automatically when both a non-empty `token` and valid `endpoint` are set (`softochain_aib_hosted_live` filter still overrides that default; returning `false` disables live calls with `softochain_aib_hosted_disabled` instead of faking a mock plan).
  - Without a site token, `is_configured()` is `false` and `generate()` returns `WP_Error` (`softochain_aib_not_configured`) explaining a site token is needed (no silent mock fallback).
  - Enforces HTTPS via `Settings::is_allowed_hosted_url()` (`http://` allowed only for `localhost`, `127.0.0.1`, `::1`; embedded URL userinfo rejected). Enforced both on save in `Settings::update()` and at call time in `Softochain_Provider`.
  - Error scrubbing redacts the configured token, `Bearer ...` headers, and `scwp_...` token strings. Site token remains encrypted at rest via `Crypto::encrypt()` and masked in `Settings::public_view()`.
  - Rejects empty or non-object `plan` payloads with `WP_Error` (`softochain_aib_empty`, HTTP `502`).
  - `readme.txt`, `languages/softochain-ai-builder.pot`, `bin/bn_extra.py`, and regenerated `languages/softochain-ai-builder-bn_BD.{po,mo}` (160 of 161 strings translated; only URL `https://softochain.com/` untranslated) updated to match.
- **MCP:** no built-in MCP endpoint. Tools are registered as WordPress Abilities (WordPress 6.9+) and served through the official WordPress MCP Adapter plugin (`includes/class-mcp-adapter.php`), installed separately. Dedicated server: `/wp-json/softochain-mcp/server` (server id `softochain-ai-builder`); STDIO via `wp mcp-adapter serve --server=softochain-ai-builder`.
- **Tools:** 12 core without WooCommerce, +11 `woo-*` with WooCommerce active (23 free total), +4 Pro generated-plugin tools when Pro is active (27 total observed on `K:\wp-test`).
- **Agent credentials:** Application Passwords created on Connect AI agent are scoped to `/softochain-mcp/server`; refused on other REST routes and XML-RPC.
- **Risky Woo actions:** payment instructions, coupons above threshold, and price removal return a preview and one-time confirm token first.
- **Pro:** builders other than Gutenberg come from the separate Pro add-on through filters. The free plugin has no locked, trial, or upsell-gated code.
- **Adapter install:** the plugin does not install MCP Adapter; the Connect screen links to WordPress.org and can only activate an already-installed adapter.

## Verification run of 2026-12-29

Synced modified runtime files (`includes/class-settings.php`, `includes/providers/class-softochain-provider.php`, `includes/class-runtime.php`, `readme.txt`, `languages/*`) into `K:\wp-test\wordpress\wp-content\plugins\softochain-ai-builder` (WordPress 7.2, PHP 8.3.36, SQLite, WooCommerce active, Pro active, MCP Adapter active).

| Check | Result |
|---|---|
| `php -l` on modified PHP files | Clean (`class-settings.php`, `class-softochain-provider.php`, `tests/unit/ProviderTest.php`); baseline full-plugin `php -l` also clean |
| `php vendor/bin/phpcs` (modified + `class-mcp-adapter.php`) | Exit 0: 0 errors, 0 warnings |
| `php vendor/bin/phpcs` (baseline full plugin) | Exit 1: 0 errors, 9 pre-existing warnings (`$class` x2, `$list` x2, `$fn`, `$readonly`, unused `$images`, unknown Woo cap `publish_products`, function call in `for` loop in `class-abstract-provider.php`) |
| `php vendor/bin/phpunit` (real WP on `K:\wp-test`) | Exit 0: `Tests: 87, Assertions: 401, Skipped: 3` (2 free-only tests skipped because Pro is active on `wp-test`; 1 adapter-missing test skipped because MCP Adapter is installed on `wp-test`) |
| `ProviderTest` new coverage | Default `gemini-3-flash-preview` and `https://aisitebuilder.softochain.com/api/builder`, empty token refuses instead of mock, valid token `POST .../plan` with `Authorization: Bearer ...` and `{system, prompt, site}`, non-HTTPS/userinfo/lookalike-localhost rejected, `http://127.0.0.1` allowed for tests, `softochain_aib_hosted_live` filter override disables without HTTP, 401/invalid-JSON/empty/list `plan` errors never leak token, token encrypted at rest |
| `Mcp_Adapter::test()` on `K:\wp-test` | `MCP_TEST_OK=yes`: 6/6 PASS (Abilities API, MCP Adapter active, `/softochain-mcp/server` route, `/mcp/mcp-adapter-default-server` route, Abilities registered `27 of 27`, Application Passwords available) |
| MCP REST `POST /softochain-mcp/server` | `initialize`: HTTP `200`, `serverInfo.name="SoftoChain AI Builder"`, `version="1.1.0"`, `Mcp-Session-Id` present; `tools/list`: HTTP `200`, `COUNT=27`; unauthenticated `tools/list`: HTTP `401` |
| `Settings::defaults()` on `K:\wp-test` | `gemini=gemini-3-flash-preview`, `softochain=https://aisitebuilder.softochain.com/api/builder`, `HOSTED_CONFIGURED_ON_WPTEST=no` (no token stored) |
| `bin/package.sh` + Python zip audit | 47 entries, 129,736 bytes, SHA-256 `b873200bb6e30bff6c0f98bc5cbd9115c395893626bea6326dd6d295434711b8`; `BAD_ENTRIES: []`, `SECRET_HITS: []`; SHA-256 matches source for `class-settings.php`, `class-softochain-provider.php`, `readme.txt`, `softochain-ai-builder-bn_BD.mo` |
| Bangla build (`python bin/build_bn.py`) | `translated 160 of 161` (only `https://softochain.com/` untranslated); LF line endings enforced |

Note on existing installs: `wp-test` still has an older persisted value `https://app.softochain.com/api/builder` inside `softochain_aib_settings`. Fresh installs get `https://aisitebuilder.softochain.com/api/builder`; existing sites that previously saved the old URL keep their stored option until changed in Settings (no automatic DB mutation was added).

## Verification run of 2026-12-17 (historical)

Earlier build checks (not re-run in this pass): wizard browser flow, Gutenberg editor block validation (0 invalid blocks), desktop/390px screenshots, REST build-site idempotency, mu-plugin mode, clean zip install/uninstall, Novamira coexistence (`novamira-evaluation.md`).

## Known limits / not verified in this pass

- Real external BYO provider keys (OpenAI, Anthropic Claude, Google Gemini, custom OpenAI-compatible) were not tested — only mocked HTTP in PHPUnit.
- Live end-to-end request from the WordPress plugin to `https://aisitebuilder.softochain.com/api/builder/plan` with a real signed `scwp_` token has not been run yet (covered only by mocked HTTP in PHPUnit; pending API deploy + QA verification).
- Antigravity / Google account sign-in provider remains an honest `501` placeholder (`softochain_aib_not_supported`; no public API).
- Streaming is not implemented.
- Cross-browser matrix, WordPress.org plugin-check tool, and re-running the 2 free-only PHPUnit tests with Pro deactivated were not run in this pass.
