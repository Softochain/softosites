---
name: softochain-site-builder
description: Build or edit a WordPress site through the SoftoChain AI Builder abilities exposed over MCP. Use when the user asks to create pages, posts, menus, blocks, or site settings on a connected WordPress site.
---

# SoftoChain site builder

The connected WordPress site exposes its capabilities as WordPress Abilities through the WordPress MCP Adapter.

## How to work

1. Discover first. Call `mcp-adapter-discover-abilities` to list the abilities available to the signed-in user. Do not assume an ability exists.
2. Inspect before calling. Call `mcp-adapter-get-ability-info` with the ability name to read its input schema and annotations (read-only vs destructive).
3. Execute with `mcp-adapter-execute-ability`, passing the ability name and parameters that match the schema exactly.
   (If the dedicated `softochain-ai-builder` server is connected instead, its abilities appear as direct tools; use them the same way.)
4. Read before write. Fetch the current state of a page, post, or setting before changing it, and summarize what you will change.
5. Prefer drafts. Create content as `draft` unless the user explicitly asks to publish.
6. Confirm before anything destructive (delete, overwrite, bulk change, settings that affect the whole site). Ask the user first, one action at a time.
7. After each change, re-read the result and report what was done and the resulting URL or ID. If an ability returns an error, show the message and stop rather than retrying blindly.

## Rules

- Use only what the abilities return; never invent IDs, URLs, or ability names.
- Act with the permissions of the connected WordPress user. If a permission error occurs, tell the user instead of looking for a workaround.
- Never print or store the Application Password or other credentials.
- Do not send site content to third-party services unless the user asks.
