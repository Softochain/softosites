# S2 report: ShopNex core (A1-A6) — DONE locally (2026-12-17)

## What works (evidence)
| Check | Command | Result |
|---|---|---|
| All softochain tests | `cd modules/softochain && npx tsx --test "tests/**/*.test.ts"` | 59 pass, 0 fail (signing 6, lifecycle/gate/limits 28, routes 16, SSO+TLS 9) |
| Routes (A5) | `tests/routes.test.ts` | bad signature, stale timestamp, replayed nonce, create/status/activate/suspend/unsuspend/terminate/delete, duplicate project 409, idempotent replay, key reuse 409, missing key 400, domain attach |
| SSO (A4) | `tests/sso-tls.test.ts` | Better Auth **accepts** the hand-built session cookie (`auth.api.getSession` returns the user, active shop set, owner member created); tampered cookie rejected; replay, expiry, wrong secret/lifetime/shop, open redirect all refused |
| TLS ask (A6) | same | app host, live shop subdomain, verified custom domain, port/trailing-dot forms allowed; unknown, unverified, root, deeper, terminated shop refused; token check |
| Live signed requests | `node scripts/softochain/s2-live.mjs` (dev server :3000 + storefront :4321) | health 200, bad sig 401, create 201, activate 200, suspend 200, storefront **403 "This store is temporarily closed"**, unsuspend 200, storefront 200, tls ask 200/404, terminate 200 |
| Typecheck | `npx tsc --noEmit -p .` in softochain, tenancy, catalog, storefront (module), api, templates/storefront | all exit 0 |
| Module graph | `node scripts/modules-check.mjs` | "The module graph is consistent." (after a Windows path fix and `--write` of docs/architecture.md) |
| OpenSpec | `openspec archive a1..a6 --yes` | 6 archived, `openspec validate --specs` 6 passed (Purpose-placeholder warnings only) |

## Decisions
- DNS TXT: code is the source of truth. `_shopnex-challenge[.<sub>]` with the **raw token** (tenancy compares the bare token). Contract doc updated.
- Closed-shop page: Bangla first, English below; suspended 403, preview ended 410, deleted 404; noindex, no-store.
- Caddy: `deploy/Caddyfile.customdomains` + `on_demand_tls { ask … }` set by start.sh only in multi mode with DOMAIN.

## Not done / caveats
- Caddy config was **not validated**: no `caddy` binary on this machine. Run `caddy validate` before any deploy.
- `pnpm-lock.yaml` not updated for `@shopnex/softochain` (pnpm install too slow here); a frozen-lockfile install in CI fails until `pnpm install` is run once with network.
- Usage `visitors_7d` / `orders_7d` stay null (no analytics yet).
- Nothing deployed; server 156.67.26.202 untouched; nothing pushed to shopnex-ai/*.
- Dev-server gotcha: the admin dev server must be started with the root `.env` exported and `DATABASE_URL=pglite:K:/SoftoSites/.data/pg`, else it falls back to Postgres (ECONNREFUSED) or answers 503 "not configured".

## Addendum 2026-12-17: nginx instead of Caddy (owner decision)
- Default proxy is now HestiaCP nginx (`deploy/nginx/`, README there). Caddy files are marked optional/unused. `deploy/start.sh` got `PROXY=none` and `STOREFRONT_HOST`.
- Core check: storefront resolves the shop from a verified custom host (tests in `modules/softochain/tests/sso-tls.test.ts`); admin resolves from session and stays under `/admin`, so `/site-admin` is an nginx alias. No core code patch.
- New `GET /api/tls/domains` (token required) feeds `softosites-sync-domains.sh`.
- Validated: script logic with fake nginx/certbot (13 tests); real `nginx -t` in `nginx:stable-alpine` with dummy certs (`validate-with-container.sh`). NOT validated: real certificate issue, Hestia's nginx include layout, runtime traffic, systemd timer.
