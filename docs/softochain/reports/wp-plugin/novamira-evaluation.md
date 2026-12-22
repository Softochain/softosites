# Novamira evaluation (checked 2026-12-17)

Method: open-source-project-evaluation approach. Facts from `gh api` / `gh release` and a shallow clone at `K:\wp-test\nov\src`, plus a real install of the v2.0.4 release ZIP into the local WordPress.

| Item | Finding | Source |
|---|---|---|
| Repo | use-novamira/novamira, 796 stars, 3 contributors, 7 open issues, created 2026-02-26, last push 2026-12-16 | `gh api repos/use-novamira/novamira` |
| License | AGPL-3.0 (files carry `AGPL-3.0-or-later` SPDX headers; copyright Ovation S.r.l.) | repo API, `LICENSES/` |
| Latest release | v2.0.4 (2026-12-16), ZIP 3.1 MB (Composer deps are vendored only in the release ZIP) | `gh release view` |
| Needs | WP 6.9+, PHP 8.0+ (Abilities API) | plugin header |
| Size / tests | ~68k lines PHP; test dirs integration, oauth, js, design-smoke (141 PHP files under tests) | clone |
| What it is | A developer-level bridge: `execute-php`, `run-wp-cli`, file read/write/edit/delete, DB access, Gutenberg and design abilities, approvals, OAuth / Application Passwords | `includes/abilities/*`, `SECURITY.md` |
| Its own security stance | "Gives an AI agent the same access as the administrator... runs PHP, reads/writes files, queries the database... by design"; approvals are explicitly NOT a security boundary | `SECURITY.md` |

## Verdict
Good, active, well-tested project, but the wrong thing to embed in a customer-facing site builder:

1. **Capability mismatch.** Arbitrary PHP / WP-CLI / DB / filesystem access is by design in Novamira. Our customers' sites must expose only a narrow whitelist of site-building actions with sanitised core blocks.
2. **License.** AGPL: copying any of its code makes our plugin AGPL-derived and conflicts with a planned paid Pro layer. Even GPL-compatible reuse would drag in the AGPL network-use clause.
3. **Maintenance.** PHP 8 / WP 6.9 minimum and a Composer-vendored dependency tree; our plugin targets PHP 7.4 / WP 6.4+.

## Decision
- **No Novamira code is copied or vendored.** Nothing in `softochain-ai-builder` derives from its source. Only the *ideas* were reused, which are not copyrightable: (a) expose site actions through the core WordPress Abilities API with `meta.mcp.public`, (b) authenticate external agents with Application Passwords, (c) block-editor oriented tools. Our implementation is original (`includes/class-tools.php`, `class-abilities.php`, `class-mcp-adapter.php`; the earlier `class-mcp-endpoint.php` has been removed).
- Attribution: this document records the inspiration; Novamira is not bundled, required or promoted by the plugin; it can be used as an optional separate MCP bridge because our abilities are public to any MCP adapter. If code is ever copied later, it must live in a separate, clearly AGPL-labelled add-on, not in this plugin.

## What we ship instead (narrow whitelist)
Current code (updated 2026-12-22): 12 tools without WooCommerce - `get-site-info`, `generate-site-plan`, `validate-site-plan`, `build-site`, `create-page`, `update-page`, `create-menu`, `create-pattern`, `add-media`, `history-list`, `history-undo`, `history-restore` - plus 11 `woo-*` tools when WooCommerce is active. Each checks a WordPress capability; content goes through an allow-list block sanitiser (unit-tested to reject `core/html`, unknown blocks and loose HTML). They are registered only through the Abilities API and served by the official WordPress MCP Adapter on a dedicated server, `/wp-json/softochain-mcp/server`. The old built-in endpoint `/wp-json/softochain-ai-builder/v1/mcp` no longer exists. Agent Application Passwords are scoped to that server route, and payment, large-coupon and price-removal actions need a confirm step.

## Coexistence test (real WordPress 7.2, 2026-12-17)
- Installed `novamira-2.0.4.zip` and activated it next to our plugin: both active, no fatal errors.
- `wp_get_abilities()` listed 33 abilities: Novamira's 17 and our 9 `softochain-ai-builder/*` at that time (the plugin now registers 12, or 23 with WooCommerce), each ours flagged `mcp.public = true`, so Novamira's / the MCP Adapter's discovery can offer them.
- Not tested: an actual external AI client calling our tools through Novamira's MCP server (no client/session was set up). Our old built-in MCP endpoint (since removed) was tested directly then (initialize, tools/list, tools/call, unsafe-block rejection, anonymous 401, subscriber 403); the MCP Adapter server has not been re-tested for this document.
- Novamira was deactivated again afterwards.
