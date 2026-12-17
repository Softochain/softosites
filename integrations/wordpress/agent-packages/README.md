# SoftoChain AI Builder: agent connection packages

Connect an AI client to a WordPress site that runs the SoftoChain AI Builder plugin and the official WordPress MCP Adapter (github.com/WordPress/mcp-adapter, v0.7.4, GPL-2.0-or-later).

Placeholders used below: `https://YOUR-SITE`, `YOUR_WP_USER`, `YOUR_APP_PASSWORD`, `YOUR_ADMIN_LOGIN`. Never paste real secrets into files you commit.

## Endpoints (verified on a real site by the project owner)

| Transport | Address | Auth |
|---|---|---|
| HTTP, adapter default server | `https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server` | HTTP Basic, `user:application-password` |
| HTTP, SoftoChain direct server | `https://YOUR-SITE/wp-json/softochain-mcp/server` | same |
| STDIO | `wp mcp-adapter serve --server=mcp-adapter-default-server --user=YOUR_ADMIN_LOGIN` (run in WP root, or add `--path=/path/to/wordpress`) | none (WP-CLI runs as that user) |

Adapter default server tools: `mcp-adapter-discover-abilities`, `mcp-adapter-get-ability-info`, `mcp-adapter-execute-ability`. The direct server exposes SoftoChain abilities as individual tools.

Create the Application Password in WordPress: Users > Profile > Application Passwords. Basic auth value = base64 of `YOUR_WP_USER:YOUR_APP_PASSWORD`:

```bash
printf '%s' 'YOUR_WP_USER:YOUR_APP_PASSWORD' | base64
```

Application Passwords need HTTPS (or a local/dev environment type) on the WordPress side. Use a dedicated low-privilege or admin user as appropriate, and revoke the password when done.

## One-step setup per client

### Claude Code (HTTP)

```bash
export SOFTO_WP_BASIC_AUTH="$(printf '%s' 'YOUR_WP_USER:YOUR_APP_PASSWORD' | base64)"
claude mcp add --transport http softochain https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server \
  --header "Authorization: Basic $SOFTO_WP_BASIC_AUTH"
```

Or copy `mcp-http.json` to `.mcp.json` in your project (supports `${VAR}` expansion).
Claude Code (STDIO): `claude mcp add --transport stdio softochain -- wp --path=/path/to/wordpress mcp-adapter serve --server=mcp-adapter-default-server --user=YOUR_ADMIN_LOGIN`

Plugin variant (bundles the connection and a guiding skill): see `claude-plugin/`. Test with `claude --plugin-dir ./claude-plugin` and `claude plugin validate ./claude-plugin`. It prompts for site URL and base64 credential via `userConfig` (credential stored as sensitive).

### Claude Desktop

Config file: Windows `%APPDATA%\Claude\claude_desktop_config.json`; macOS `~/Library/Application Support/Claude/claude_desktop_config.json`; Linux `~/.config/Claude/claude_desktop_config.json` (Settings > Developer > Edit Config). Restart fully after editing.

STDIO (needs WP-CLI on the same machine): put the `softochain-adapter-stdio` entry from `mcp-stdio.json` under `mcpServers`.

HTTP: the documented config-file format is for local (command) servers. For a remote site with Basic auth, use the proxy:

```json
{
  "mcpServers": {
    "softochain": {
      "command": "npx",
      "args": ["-y", "@automattic/mcp-wordpress-remote@latest"],
      "env": {
        "WP_API_URL": "https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server",
        "WP_API_USERNAME": "YOUR_WP_USER",
        "WP_API_PASSWORD": "YOUR_APP_PASSWORD"
      }
    }
  }
}
```

(Alternatively add the URL as a custom connector in the Claude apps; that path expects OAuth or a header credential and was not tested here.)

### Cursor

Config: project `.cursor/mcp.json` or global `~/.cursor/mcp.json`. Remote entries use `url` + optional `headers`; `${env:NAME}` interpolation is supported.

```json
{
  "mcpServers": {
    "softochain": {
      "url": "https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server",
      "headers": { "Authorization": "Basic ${env:SOFTO_WP_BASIC_AUTH}" }
    }
  }
}
```

STDIO: `{ "mcpServers": { "softochain": { "command": "wp", "args": ["--path=/path/to/wordpress","mcp-adapter","serve","--server=mcp-adapter-default-server","--user=YOUR_ADMIN_LOGIN"] } } }`

### Codex CLI

Config: `~/.codex/config.toml` (or `.codex/config.toml` in a trusted project).

```toml
# HTTP
[mcp_servers.softochain]
url = "https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server"
env_http_headers = { "Authorization" = "SOFTO_WP_AUTH_HEADER" }   # env var holds the full value: Basic <base64>

# STDIO
[mcp_servers.softochain_stdio]
command = "wp"
args = ["--path=/path/to/wordpress", "mcp-adapter", "serve", "--server=mcp-adapter-default-server", "--user=YOUR_ADMIN_LOGIN"]
```

Note: `bearer_token_env_var` sends a Bearer token, which is not what Application Passwords use; use `env_http_headers` (or `http_headers`) with a Basic value. CLI form for STDIO: `codex mcp add softochain -- wp mcp-adapter serve ...`.

### Antigravity

Config: `~/.gemini/config/mcp_config.json` (global) or `.agents/mcp_config.json` (workspace). In the IDE: agent panel > MCP Servers > Manage MCP Servers > View raw config. Remote key is `serverUrl` (not `url`), with optional `headers`.

```json
{
  "mcpServers": {
    "softochain": {
      "serverUrl": "https://YOUR-SITE/wp-json/mcp/mcp-adapter-default-server",
      "headers": { "Authorization": "Basic BASE64_OF_USER_COLON_APP_PASSWORD" }
    }
  }
}
```

STDIO: same `command`/`args` shape as `mcp-stdio.json`.

## Files here

- `mcp-http.json`, `mcp-stdio.json`: generic examples (Claude Code / `.mcp.json` shape; adapt key names per client above).
- `claude-plugin/`: Claude Code plugin (`.claude-plugin/plugin.json`, `.mcp.json`, `skills/softochain-site-builder/SKILL.md`).

## Verification log (date 2026-12-17)

Verified from official public docs fetched on 2026-12-17:

- Claude Code plugin manifest (`.claude-plugin/plugin.json`, only `name` required, other dirs at plugin root, `.mcp.json` at root, `${user_config.KEY}` substitution in MCP `url`/`headers`, `sensitive` userConfig, `${CLAUDE_PLUGIN_ROOT}`): https://code.claude.com/docs/en/plugins-reference
- Claude Code `.mcp.json` format (`type: http|stdio`, `headers`, `${VAR}` expansion), `claude mcp add` syntax: https://code.claude.com/docs/en/mcp
- SKILL.md frontmatter and plugin skill location: https://code.claude.com/docs/en/skills
- Claude Desktop config file paths and `mcpServers` command format: https://modelcontextprotocol.io/docs/develop/connect-local-servers
- Codex CLI `config.toml` keys (`command`, `args`, `env`, `url`, `bearer_token_env_var`, `http_headers`, `env_http_headers`), `codex mcp add`: https://learn.chatgpt.com/docs/extend/mcp?surface=cli (redirect target of developers.openai.com/codex/mcp)
- Antigravity `mcp_config.json` paths, `serverUrl`, `headers`: https://antigravity.google/docs/mcp
- `@automattic/mcp-wordpress-remote` env names (`WP_API_URL` required; `WP_API_USERNAME`, `WP_API_PASSWORD` listed as legacy auth; OAuth vars exist): https://github.com/Automattic/mcp-wordpress-remote . Its README says clients that support Streamable HTTP can connect directly to the adapter endpoint without the proxy.

Partly verified or caveats:

- Cursor: `cursor.com/docs/...` URLs 308-redirect to `docs.grok.com/build/agents-window/mcp`, a page branded "Grok Build" that documents `.cursor/mcp.json`, `~/.cursor/mcp.json`, `url`/`headers`, `${env:NAME}`. Format matches what I know of Cursor, but the docs host and branding are odd; re-check in your Cursor install.
- Claude Desktop remote (HTTP) servers via the JSON file: not verified. The fetched page only documents command-based servers; the proxy route above relies on the verified proxy README.
- Antigravity App vs IDE vs CLI docs differ in places; the exact App file path is not stated in the docs.

Not verified:

- That the WordPress adapter accepts `Basic` auth through every client above end to end (verified only by the owner with direct HTTP on a real site). The adapter's tool names and endpoints come from the owner's verification, not re-fetched here.
- Behavior of the plugin's `userConfig` prompt UI in practice (manifest fields verified from docs; `claude plugin validate` was not run, since no live commands were run).
- The adapter STDIO command was not re-run here (no live site access).
