# Marketplace connector design: SoftoChain AI Builder

Status: design only, no gateway built. Written 2026-12-17.
Legend: [V] verified from a public doc (URL + date 2026-12-17), [A] assumption or my design choice, [U] could not verify.

## 1. Problem

Each customer's WordPress site has its own domain. Marketplaces (Claude directory, ChatGPT plugin/app directory, Cursor marketplace) list one stable remote MCP URL, usually with OAuth. So a SoftoChain-hosted gateway is needed: one URL, OAuth to the end user, and per-site proxying to `https://SITE/wp-json/mcp/mcp-adapter-default-server` (or `.../softochain-mcp/server`) using a stored per-site credential.

Alternative worth knowing: Claude supports per-customer URLs via a URL pattern, so each customer could connect directly to their own site, but this listing type is published only for Verified connectors and its review is longer [V: claude.com/docs/connectors/building/authentication.md]. WordPress sites do not speak MCP OAuth by default, so a gateway is still the practical route [A].

## 2. Architecture [A]

```
Client (Claude/ChatGPT/Cursor) --HTTPS, OAuth bearer--> gateway.softochain.example/mcp
   Gateway: OAuth AS + MCP resource server (Streamable HTTP)
     1. validate token (signature, aud = gateway resource, expiry, scope)
     2. resolve tenant + site from token claims
     3. load site credential (decrypted in memory only)
     4. forward JSON-RPC to https://SITE/wp-json/mcp/... with Basic auth
     5. filter/limit response, write audit record
```

Components: (a) OAuth authorization server + consent UI; (b) MCP resource server that re-exposes the adapter's 3 tools (or the direct server's tools) with correct annotations; (c) site registry + encrypted credential vault; (d) rate limiter, audit log, SSRF-safe HTTP client.

## 3. Auth flow [A, shaped by verified client requirements in section 5]

1. User installs the connector in the client; client hits gateway, gets `401` + `WWW-Authenticate: Bearer resource_metadata=...`, discovers the AS via protected resource metadata.
2. Client registers (DCR or CIMD) and starts authorization code + PKCE S256.
3. Gateway login page: user signs in to a SoftoChain account, then picks or adds a site.
4. Adding a site: user enters site URL. Preferred: WordPress's built-in Application Password authorization flow (`/wp-admin/authorize-application.php`, with `success_url` back to the gateway) so the user approves on their own site and the gateway receives the password without copy-paste. [U: not fetched here; standard WordPress core feature, confirm in developer.wordpress.org before building]. Fallback: user pastes an Application Password.
5. Gateway verifies the site (HTTPS, plugin + adapter present, a test `tools/list`), stores credential, issues an access token bound to (user, site, scopes) and a rotating refresh token.
6. Per request: token -> site -> credential -> proxy.

Multi-site users: either one token per site (simplest, one connector instance per site) or a site-selection tool. Recommend one connection per site to keep the blast radius small [A].

## 4. Security and operations [A]

- Tenant isolation: every DB row keyed by tenant id; token carries tenant + site id; gateway never accepts a site URL from the model or tool arguments (prevents using the gateway as an open proxy). SSRF controls: resolve DNS, block private/link-local/metadata ranges, no redirects to other hosts, require HTTPS, pin the verified host.
- Credential storage: Application Passwords encrypted with envelope encryption (KMS-held key, per-tenant data key); decrypt only per request; never log; rotation and one-click revoke (also tell user to revoke in WP). Gateway never stores user's WordPress login password.
- Tokens: short-lived access tokens (e.g. 15-60 min), rotating refresh tokens (Claude requires correct `invalid_grant` errors and recommends rotation for public clients [V: claude.com/docs/connectors/building/authentication.md]), token audience = gateway resource URL.
- Rate limits: per token, per site, per tenant; per-site concurrency cap so a customer's WP is not overloaded; backoff on 429/5xx from WP. Numbers [A]: start 60 req/min/site, tool timeout under 240 s (Claude hosted limit [V: claude.com/docs/connectors/building]).
- Audit: log tenant, site, client id, tool/ability name, annotation class (read/write/destructive), status, latency, request id; do not log full content or credentials; retention 90 days default [A]. Expose to the customer in a dashboard.
- Destructive abilities: advertise annotations honestly (see section 5), consider server-side confirm step or a per-site "read-only mode" toggle [A].
- Availability: WAFs/hosts may block the gateway IP; publish static egress IPs for customers to allowlist [A].

## 5. Marketplace requirements

### 5.1 Claude (Anthropic directory)

Verified from https://claude.com/docs/directory/publish.md , /connectors/building.md , /connectors/building/authentication.md , /connectors/building/review-criteria.md , /connectors/building/submission.md (all fetched 2026-12-17):

- [V] No separate "Claude Marketplace" submission; you submit to the directory via the developer portal claude.ai/directory/manage. Requires a paid plan (Pro/Max/Ultra/Team/Enterprise); Free cannot submit. Two submission kinds: plugin bundle (public GitHub repo) and MCP connector (server URL).
- [V] Remote server over HTTPS, Streamable HTTP transport (legacy SSE being deprecated). Claude follows MCP auth specs 2025-03-26, 2025-06-18, 2025-11-25.
- [V] OAuth 2.0 required "for authenticated services". Claude uses DCR or CIMD; also Anthropic-held client credentials. Redirect URI `https://claude.ai/api/mcp/auth_callback`; Claude Code uses loopback redirect on any port. S256 PKCE. `401` with `WWW-Authenticate` resource_metadata required; PRM `resource` must equal the server URL; only the first `authorization_servers` entry is used. Discovery/registration/token endpoints must answer within 10 s (30 s for refresh). `/token` must accept `application/x-www-form-urlencoded`. Machine-to-machine `client_credentials` is not supported.
- [V] Static credential header (`static_headers`) is available only for custom connectors (user-added by URL), not as the directory auth type listed; a fixed key means all members of a team share it.
- [V] Every tool needs `title` plus `readOnlyHint` or `destructiveHint`; names 64 chars or fewer; read and write operations must be separate tools (no catch-all tool mixing GET and POST); no prompt-injection-style descriptions; no collecting conversation data beyond need; must call first-party APIs and "the MCP server domain should match your service"; generic error messages fail review.
- [V] Implication: the adapter's single `mcp-adapter-execute-ability` tool runs both reads and writes, which resembles the rejected catch-all pattern. Plan to expose abilities as individual tools split by read/write/destructive, i.e. the `softochain-ai-builder` direct server model, via the gateway [A, inference].
- [V] Submission needs: documentation URL, privacy policy URL, support contact, icon, listing text (name 100 chars, description 2,000), company info, data-handling declaration, 7 compliance acknowledgments. Public documentation required by publish date. Missing/incomplete privacy policy is flagged "immediate rejection" in the page (stated for local connectors; treat as required for all [A]).
- [V] Default listing is "Community" after an automated scan; Anthropic may escalate to Verified review with reviewer test account (no secrets in portal). URL-pattern (per-customer URL) listings need Verified. Review time not fixed.
- [V] Plugin option: Claude Code plugin manifest supports `privacyPolicyUrl`, `supportUrl`, `documentationUrl`, `termsOfServiceUrl`, `icon` for the directory (https://code.claude.com/docs/en/plugins-reference). Plugin name may not begin with `claude-`/`anthropic-`.
- [V] Escalation: mcp-review@anthropic.com; directory@anthropic.com.
- [U] Claude outbound IP list exists (platform.claude.com/docs/en/api/ip-addresses, linked from the auth page) but I did not fetch the actual ranges.

### 5.2 OpenAI (ChatGPT / Codex plugin directory)

Verified from https://developers.openai.com/apps-sdk/deploy/submission , https://developers.openai.com/plugins/deploy/app-review.md , https://developers.openai.com/apps-sdk/build/auth (fetched 2026-12-17):

- [V] Submission is now framed as a plugin submitted to the directory in ChatGPT and Codex; one remote MCP server per plugin, stable public HTTPS URL.
- [V] `auth.type`: `none`, `oauth` or `mixed`. OAuth modes: `provided` client, `dcr`, `cimd`. All OAuth endpoints HTTPS. "Public remote submissions don't support API keys, fixed bearer tokens, or nonempty server headers." Client credentials, service accounts, JWT bearer and custom API keys are not supported by ChatGPT.
- [V] OAuth details: PRM at `/.well-known/oauth-protected-resource`, `401` + `WWW-Authenticate` challenge, verify token audience, S256 PKCE required in AS metadata, redirect `https://chatgpt.com/connector_platform_oauth_redirect` (or `https://chatgpt.com/connector/oauth/{callback_id}` without issuer identification); allowlist the exact URI shown in the management page.
- [V] Listing: HTTPS `websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL`, same publisher; domain verification by hosting a token at `/.well-known/openai-apps-challenge`; displayName/shortDescription 30 chars, longDescription 4,000; icons square 48x48 or larger.
- [V] Review: 5 positive + 3 negative test cases, demo video URL, reviewer credentials without MFA/SMS/magic links/private network, release notes. New tools stay unavailable until approved; origin (scheme/host/port) must stay fixed across versions, otherwise new plugin. EU data residency projects cannot currently submit MCP plugins. Reviewers can reject/remove anytime. Do not announce launch before contacting press@openai.com.
- [V] Data handling: return only what the request needs; strip internal IDs, telemetry, tokens; privacy policy must disclose every category of personal data collected/processed/returned. Annotations: `readOnlyHint`, `destructiveHint`, `openWorldHint` are shown in the dashboard and must be accurate (a WordPress-site tool is "bounded private account" so `openWorldHint=false`, [A] interpretation).

### 5.3 Cursor

Verified from https://cursor.com/docs/plugins (search result), and the redirected docs at https://docs.grok.com/build/agents-window/reference/plugins and /mcp (fetched 2026-12-17; note the host and "Grok Build" branding, see caveat):

- [V] Plugin = directory with `.cursor-plugin/plugin.json` (only `name` required, lowercase kebab-case) and `mcp.json` at the plugin root. Submit by pushing to a public Git repo and submitting the link at https://cursor.com/marketplace/publish ; checklist: valid manifest, unique name, description, valid components, committed logo (relative path), README, local test. Manifest paths relative, no `..`.
- [V] MCP OAuth in the client: authorization code + PKCE, optional static `auth` (CLIENT_ID, CLIENT_SECRET, scopes), redirect URLs `https://www.cursor.com/agents/mcp/oauth/callback` and `http://localhost:8787/callback`; headers with `${env:NAME}` supported.
- [V, weak] Forum reports (forum.cursor.com) say submissions can sit pending for months and mention cursor.com/directory as another listing path; anecdotal, unconfirmed by official docs.
- [U] No official Cursor rules found for MCP hosting, auth or security review; privacy-policy requirement not documented in what I fetched.
- Caveat: cursor.com/docs URLs redirect to docs.grok.com with Grok Build branding. Re-check before relying on it.

### 5.4 Others

- [V] Codex shares OpenAI's plugin submission (5.2): https://developers.openai.com/codex/submit-plugins (appeared in search; content covered by the submission page above).
- [V] Antigravity supports user-added MCP servers, DCR-based OAuth, and plugins can add servers (https://antigravity.google/docs/mcp); [U] I found no public marketplace submission process.
- [U] Not researched: Microsoft Copilot/VS Code, Gemini CLI/extensions, Perplexity, Zed, Cline, official MCP Registry (registry.modelcontextprotocol.io was linked from the MCP docs but its publishing rules were not fetched).

## 6. Compatibility matrix for our design

| Need | Claude | ChatGPT/Codex | Cursor |
|---|---|---|---|
| Single stable URL | yes | yes (fixed origin) | yes [A] |
| OAuth (DCR/CIMD) at gateway | required | required (no API keys) | supported |
| Fixed API key / Basic auth to customer sites | custom connector only | not allowed for public | via headers (not directory-reviewed) |
| Per-customer URL | URL pattern, Verified only | not described [U] | n/a |
| Tool annotations | title + read/destructive hint | read/destructive/openWorld hints | not documented [U] |

Conclusion: the gateway must own OAuth; per-site Basic auth stays strictly between gateway and WordPress.

## 7. Privacy policy and data handling

Needed as a public HTTPS page (Claude and OpenAI both require a URL; same publisher/domain as the listing for OpenAI) [V]. It should state [A, aligned with the verified required topics: data collected, usage/storage, third-party sharing, retention, contact]:

- Data categories: SoftoChain account (email), site URLs, encrypted Application Passwords, OAuth tokens, audit metadata, and site content that passes through tool calls (pages, posts, settings, possibly user records if abilities expose them).
- Processing: content is proxied, not stored, except audit metadata; state exactly what is logged and for how long.
- Sharing: hosting/KMS providers as subprocessors; no sale, no model training on customer content; the connecting AI vendor receives tool results under the user's own account terms.
- Retention and deletion: disconnect deletes credentials immediately; audit logs deleted after N days; account deletion endpoint.
- Security summary: encryption in transit and at rest, access controls, incident contact.
- Region: single region at launch [A]; note OpenAI currently blocks EU-data-residency projects from MCP plugins [V].
- Also needed: Terms of Service URL (OpenAI requires), support contact, DPA template for business customers [A], GDPR/CCPA statements [A, legal review needed].
- Minimization in responses: strip internal IDs/tokens/debug output; avoid returning user lists or emails unless asked [V for OpenAI; good practice for Claude].

## 8. Open items before building

1. Decide tool surface: individual read/write/destructive tools (needed for Claude review) rather than the single execute tool.
2. Prove WordPress Application Password authorization flow from the gateway on 2-3 host types (some hosts strip Authorization headers or block REST) [U].
3. Pick OAuth AS implementation (build vs. managed IdP) that supports CIMD + DCR, S256, `/token` form-encoded, refresh rotation.
4. Legal: privacy policy, ToS, DPA, subprocessor list.
5. Review prep assets: demo site + test account without MFA, demo video, 5+3 test cases, docs page, icons, test prompts.
6. Re-verify every [V] item at submission time; marketplace rules and doc hosts are changing quickly (Cursor docs redirect, OpenAI "apps" now "plugins").
