=== SoftoChain AI Builder ===
Contributors: softochain
Tags: ai, website builder, gutenberg, site builder, block editor
Requires at least: 6.4
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.1.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Describe your business, review an AI plan, and build a real site with Gutenberg and WooCommerce blocks. Bring your own AI or connect an AI agent.

== Description ==

SoftoChain AI Builder turns a short questionnaire into a complete WordPress site:

1. Answer a few questions (business name, idea, category, language English or Bangla, tone, pages).
2. The AI proposes a structured site plan: pages, sections, copy, menu, colours, fonts, image placeholders.
3. You review and edit the plan. Nothing is created yet.
4. One click builds the pages, posts, navigation menu, site title and tagline, homepage settings, colour palette and reusable patterns.

**Gutenberg only (free).** Everything is built from native core blocks, so the result stays editable in the normal block editor. Other page builders are provided by a separate paid add-on (SoftoChain AI Builder Pro); the free plugin contains none of that code.

**Bring your own AI.** Settings -> AI provider:

* OpenAI (ChatGPT API key)
* Anthropic Claude (API key)
* Google Gemini (API key)
* Any OpenAI-compatible endpoint (your own base URL, key and model)
* SoftoChain hosted AI (currently a mocked placeholder until the hosted service is live)
* Mock provider (offline, no key; good for testing)

**Honest note about Google Antigravity / account sign-in.** There is no public API that lets a WordPress plugin use a Google or Antigravity account login as an AI provider, so this plugin does not pretend to. Use a Gemini API key, or connect Antigravity as an MCP client to this site (below).

**Connect your own AI agent (MCP).** The plugin registers its tools as WordPress Abilities (WordPress 6.9+; the page builder itself works on older versions) and serves them through the official [WordPress MCP Adapter](https://github.com/WordPress/mcp-adapter). The adapter is not bundled: AI Site Builder -> Connect AI agent detects it and offers a one-click install and activation. That screen shows the endpoint, config snippets for Claude Desktop, Claude Code, Cursor, Codex and Antigravity, creates and revokes an Application Password, and has a Test connection button. HTTP (Application Password) and STDIO (`wp mcp-adapter serve --server=softochain-ai-builder --user=<admin>`) are supported. Every ability has an input schema, a permission check and an audit-log entry. There is deliberately no arbitrary PHP, SQL, shell or file access in this plugin.

**Abilities.** Site plan and pages: get-site-info, generate-site-plan, validate-site-plan, build-site, create-page, update-page. Menus and design: create-menu, create-pattern, design tokens. Media: add-media. WooCommerce: store setup, simple and variable products, categories, attributes, coupons, shipping zones, tax and payment settings, Cash on Delivery and manual bKash / Nagad payment instructions. History: history-list, history-undo, history-restore.

**WooCommerce.** When WooCommerce is active, ecommerce sites get a store plan: Shop, Cart, Checkout and My account pages built with WooCommerce blocks, sample products, shipping zone and payment settings. Core WooCommerce does the selling; this plugin does not take payments itself.

**History and Undo.** Every change an AI agent or the builder makes is recorded under `wp-content/uploads/softochain-ai-builder/history/` with the earlier content. The History tab shows a timeline, undoes the last step and restores to an earlier step with a preview. Retention (number of steps and disk limit) is set there; oldest entries are removed first.

**Security.** API keys are encrypted at rest with your WordPress salts and are never shown again. All screens and routes need `manage_options` (tools check their own capability), requests use nonces or Application Passwords, generated markup is validated against an allow-list of core blocks and sanitised with wp_kses, and image downloads block private/loopback addresses.

**Usage limit.** A daily generation limit (default 20, 0 = unlimited) protects your AI budget. Hosts can change it with the `softochain_aib_daily_limit` filter.

**Preinstalling for hosting customers.** Drop `mu/softochain-ai-builder-mu-loader.php` into `wp-content/mu-plugins/` together with the plugin folder (see mu/README.md in the plugin folder).

= External services =
Nothing is sent anywhere until you choose a provider or install the MCP Adapter. When you choose a provider, the plugin sends your business brief (never your keys to anyone else) to that provider's API: api.openai.com, api.anthropic.com, generativelanguage.googleapis.com, your own custom endpoint, or the SoftoChain hosted endpoint. The Connect AI agent screen installs the MCP Adapter from WordPress.org only when you press Install; while the adapter is not listed there it shows the link to download its release from github.com/WordPress/mcp-adapter instead. Nothing is sent while the Mock provider is selected. See each provider's own terms and privacy policy.

== Installation ==

1. Upload the plugin ZIP via Plugins -> Add New -> Upload, then activate.
2. Open AI Site Builder, choose a provider under "AI provider" (or keep Mock to try it), then run "Build my site".
3. A block theme such as Twenty Twenty-Five gives the best result.

== Frequently Asked Questions ==

= Does it work without an AI key? =
Yes: the Mock provider creates a sample site with no key and no network.

= Which blocks are used? =
Core blocks only: group, columns, heading, paragraph, buttons, image, list, quote, details and navigation links.

= Will it overwrite my content? =
It creates or updates only pages it created itself (tracked by hidden meta) and moves the default "Hello world" post and "Sample Page" to the trash. Review the plan first.

= Is streaming supported? =
Not yet. Requests are one-shot with automatic retry; the UI shows progress and a retry button on errors.

== Changelog ==

= 1.1.0 =
* Official WordPress MCP Adapter support, Connect AI agent screen.
* WooCommerce abilities and ecommerce site plan.
* History with Undo and Restore.

= 1.0.0 =
* First release.
