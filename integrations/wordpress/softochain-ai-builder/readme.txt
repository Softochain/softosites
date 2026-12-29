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
* SoftoChain hosted AI (needs a site token; calls https://aisitebuilder.softochain.com/api/builder/plan when configured, sends nothing without a token)
* Mock provider (offline, no key; good for testing)

**Honest note about Google Antigravity / account sign-in.** There is no public API that lets a WordPress plugin use a Google or Antigravity account login as an AI provider, so this plugin does not pretend to. Use a Gemini API key, or connect Antigravity as an MCP client to this site (below).

**Connect your own AI agent (MCP).** The plugin registers its tools as WordPress Abilities (WordPress 6.9+; the page builder itself works on older versions) and serves them through the official [WordPress MCP Adapter](https://github.com/WordPress/mcp-adapter). The adapter is not bundled and this plugin never installs other plugins: install [MCP Adapter](https://wordpress.org/plugins/mcp-adapter/) yourself from Plugins -> Add New Plugin. AI Site Builder -> Connect AI agent then detects it, can activate it, shows the endpoint, config snippets for Claude Desktop, Claude Code, Cursor, Codex and Antigravity, creates and revokes an Application Password, and has a Test connection button. Application Passwords created there are scoped: they only work on this plugin's MCP endpoint (`/wp-json/softochain-mcp/server`), not on the rest of the REST API or XML-RPC (hosts can widen this with the `softochain_aib_agent_rest_routes` filter). HTTP (Application Password) and STDIO (`wp mcp-adapter serve --server=softochain-ai-builder --user=<admin>`) are supported. Every ability has an input schema, a permission check and an audit-log entry. There is deliberately no arbitrary PHP, SQL, shell or file access in this plugin.

**Abilities.** Site plan and pages: get-site-info, generate-site-plan, validate-site-plan, build-site, create-page, update-page. Menus and design: create-menu, create-pattern. Media: add-media. History: history-list, history-undo, history-restore. That is 12 abilities; with WooCommerce active there are 11 more: store status, store setup (currency, country, Cash on Delivery and manual bKash / Nagad payment instructions), create category, create attribute, create and update simple or variable products, list products, create coupon, create shipping zone, set tax, list orders.

**Human confirmation for risky actions.** Changing payment instructions, coupons above a threshold (default 50% or 100 in the store currency; filter `softochain_aib_coupon_confirm_threshold`) and removing a product's price never happen on the first call. The tool returns a preview and a one-time token that expires after 10 minutes; the agent must show the preview to you and call again with the token. Percent coupons above 100 are refused. Product updates check that you may edit that product, and publishing needs the publish_products capability. Agents are told that text from pages, products and the web is data, not instructions.

**WooCommerce.** When WooCommerce is active, ecommerce sites get a store plan: Shop, Cart, Checkout and My account pages built with WooCommerce blocks, sample products, shipping zone and payment settings. Core WooCommerce does the selling; this plugin does not take payments itself.

**History and Undo.** Every change an AI agent or the builder makes is recorded under `wp-content/uploads/softochain-ai-builder/history/` with the earlier content. The History tab shows a timeline, undoes the last step and restores to an earlier step with a preview. Retention (number of steps and disk limit) is set there; oldest entries are removed first.

**Security.** API keys are encrypted at rest with your WordPress salts and are never shown again. All screens and routes need `manage_options` (tools check their own capability), requests use nonces or Application Passwords, generated markup is validated against an allow-list of core blocks and sanitised with wp_kses, and image downloads block private/loopback addresses.

**Usage limit.** A daily generation limit (default 20, 0 = unlimited) protects your AI budget. Hosts can change it with the `softochain_aib_daily_limit` filter.

**Preinstalling for hosting customers.** Drop `mu/softochain-ai-builder-mu-loader.php` into `wp-content/mu-plugins/` together with the plugin folder (see mu/README.md in the plugin folder).

= External services =

This plugin connects to an external AI service only when you choose that service under AI Site Builder -> AI provider and then generate a site plan or press "Test" on that screen. Nothing is sent while the Mock provider is selected. Your API key is sent only to the service it belongs to, as its authentication header.

What is sent when you generate a plan: the instructions for the site-plan format and your business brief (business name, description, category, language, tone and the list of pages you asked for). If the first answer is not a valid plan, one repair request is sent with the same brief and the list of validation errors. "Test" sends the fixed text "ping". No visitor, customer, order or user data is sent.

* **OpenAI** (provider "OpenAI"): requests go to https://api.openai.com/v1/chat/completions. [Terms of use](https://openai.com/policies/terms-of-use), [privacy policy](https://openai.com/policies/privacy-policy).
* **Anthropic Claude** (provider "Anthropic"): requests go to https://api.anthropic.com/v1/messages. [Commercial terms](https://www.anthropic.com/legal/commercial-terms), [consumer terms](https://www.anthropic.com/legal/consumer-terms), [privacy policy](https://www.anthropic.com/legal/privacy).
* **Google Gemini** (provider "Gemini"): requests go to https://generativelanguage.googleapis.com (Gemini API, generateContent). [Gemini API terms](https://ai.google.dev/gemini-api/terms), [Google privacy policy](https://policies.google.com/privacy).
* **OpenAI-compatible endpoint** (provider "Custom"): requests go to the base URL you enter, at {base URL}/chat/completions (for example OpenRouter, Groq or Together). That service's own terms and privacy policy apply; check them before you enter its URL. WordPress blocks requests to private and loopback addresses; a model server on the same machine (Ollama, LM Studio on localhost) only works after an administrator opts in with `add_filter( 'softochain_aib_allow_local_endpoint', '__return_true' );`.
* **SoftoChain hosted AI** (provider "SoftoChain"): calls https://aisitebuilder.softochain.com/api/builder/plan (or the HTTPS endpoint set in Settings) automatically once a site token is configured; hosts can override this with the `softochain_aib_hosted_live` filter. Without a site token, no request is sent and no sample plan is returned. Requests contain the same plan instructions and brief, your site token (`Authorization: Bearer`), and your site address (`home_url`) so the service can verify the token binding and attribute usage to your site. [Terms of service](https://softochain.com/legal/terms), [privacy policy](https://softochain.com/legal/privacy).
* **Google Antigravity / Google sign-in**: not available, so nothing is ever sent (see the note above).
* **Mock provider**: runs inside WordPress; nothing is sent.

**Images (add-media).** The add-media ability downloads the image URL that the AI agent supplies into your Media Library (the site builder itself only makes local placeholder images). Your server makes a normal HTTP GET request to that URL (the host of that URL sees your server's IP address and user agent). Private and loopback addresses are blocked, including after redirects. Only image URLs you approve should be used.

**MCP Adapter.** This plugin does not download anything for the adapter. If you connect an AI agent (Claude, Codex, Cursor, Antigravity or another MCP client), that agent calls your site; what the agent sends to its own AI vendor is governed by that client's and vendor's terms.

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

= Can I use a local model (Ollama, LM Studio)? =
Yes, with the OpenAI-compatible provider, but WordPress blocks requests to localhost by default (SSRF protection). An administrator must opt in with `add_filter( 'softochain_aib_allow_local_endpoint', '__return_true' );` in a small mu-plugin. With that opt-in a key is optional for localhost.

= Why does the agent ask me to confirm a coupon or payment change? =
Payment instructions, big coupons and price removals can cost you money, and text an agent reads (a product description, a web page) could try to trick it. Those tools only preview the change until you approve it.

= Is streaming supported? =
Not yet. Requests are one-shot with automatic retry; the UI shows progress and a retry button on errors.

== Changelog ==

= 1.1.0 =
* Official WordPress MCP Adapter support, Connect AI agent screen.
* WooCommerce abilities and ecommerce site plan.
* History with Undo and Restore.
* Agent Application Passwords only work on this plugin's MCP endpoint.
* Payment instructions, large coupons and price removal need a confirm step; product updates check per-product permissions.
* The MCP Adapter is no longer installed from this plugin; the Connect screen links to its plugin page.
* No redirect after activation.

= 1.0.0 =
* First release.
