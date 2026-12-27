# SoftoSites on HestiaCP nginx + Podman (the default for SoftoChain)

Decision 2026-12-17: the server (156.67.26.202) runs HestiaCP, nginx and Podman. Caddy files in `deploy/` stay but are optional and unused.
**Nothing here has been run on the server.** Test on staging first (docs/softochain/DETAILED-PLAN.md section 4).

## Shape

```
                       host nginx (HestiaCP)                         Podman container "softosites" (PROXY=none)
https://aisitebuilder.softochain.com          ──►  /admin /api /_serverFn /checkout /assets /fonts ──► 127.0.0.1:3001  admin
https://<slug>.aisitebuilder.softochain.com   ──►  everything else                                  ──► 127.0.0.1:4321  storefront
https://customer.com                          ──►  same split; /site-admin  ──302──► /admin (same host)
```

- `aisitebuilder.softochain.com` is both `APP_URL` and `ROOT_DOMAIN`; its wildcard certificate comes from DNS-01.
- A customer domain is served only after ShopNex lists it as **verified** (DNS TXT proof) and its shop is not deleted.
- Host header is passed unchanged and `X-Forwarded-Host` is overwritten with it, so the shop is resolved from the host.
- `/api/softochain/*` (the FOSSBilling provisioning API) on the platform host answers only the addresses in
  `PROVISION_ALLOW_IPS` (loopback and the server's own public IP; 403 for anyone else). It is a second layer behind the HMAC
  signature (review M6). If the platform host is ever put behind a CDN or proxy, FOSSBilling's requests would arrive from the
  CDN's addresses: point FOSSBilling's ShopNex URL at a name that resolves to this server directly instead of widening the list.
- `/api/softochain/*` and `/api/tls/*` answer 404 on shop and customer hosts. A customer host's `/site-admin` is an alias of `/admin`
  on the same host; the admin session is that host's own cookie (SSO links must be opened on the customer's host).
- A suspended or expired shop stays served (it shows the closed page) with `X-Robots-Tag: noindex`.

## Files

| File | Purpose |
|---|---|
| `templates/base.conf.template` | platform host + `*.` shop subdomains (rendered by `softosites-install-base.sh`) |
| `templates/custom-domain.conf.template`, `custom-domain-acme.conf.template` | per customer domain: full block, and the port-80-only block used while the certificate is requested |
| `templates/proxy.inc.template` | shared proxy headers, websocket upgrade |
| `templates/cache.conf.template`, `storefront-cache.inc.template` | storefront microcache: cache zone + bypass maps (http level, `conf.d/softosites-00-cache.conf`) and the `location /` include (see *Page cache and purge*) |
| `softosites-install-base.sh` | install/update the platform block |
| `issue-wildcard-cert.sh` | wildcard certificate via acme.sh DNS-01 (needs your DNS provider's API credentials) |
| `softosites-domain-add.sh` / `-remove.sh` | idempotent; cert via certbot webroot (or acme.sh), `nginx -t` before reload, rollback on failure, `--dry-run` |
| `softosites-sync-domains.sh` + `systemd/` | the "domain verified / removed" hook: pulls `GET /api/tls/domains` every minute and reconciles |
| `validate-with-container.sh` | renders everything with dummy certs and runs the real `nginx -t` in a throw-away container |

Why not HestiaCP's `v-add-letsencrypt-domain`: it needs the domain added as a Hestia web domain (Apache/PHP vhost, its own nginx
template) and cannot issue wildcards. Plain certbot webroot with our own server block avoids touching Hestia's web domains.

## Install on the server (once; staging first)

1. Container (rootless or root Podman; ports on loopback only):
   `podman run -d --name softosites --env-file /etc/softosites/shopnex.env -e PROXY=none -e STOREFRONT_HOST=0.0.0.0 -p 127.0.0.1:3001:3001 -p 127.0.0.1:4321:4321 -v softosites-data:/data ghcr.io/softochain/softosites:<git-sha12>`  (built by CI or `deploy/ops/build-image.sh`; never `latest`; see `deploy/ops/README.md`)
   with, in the env file: `TENANCY_MODE=multi`, `APP_URL=https://aisitebuilder.softochain.com`, `ROOT_DOMAIN=aisitebuilder.softochain.com`,
   `SOFTOCHAIN_SHARED_SECRET`, `SOFTOCHAIN_SERVER_IP=156.67.26.202`, `TLS_ASK_TOKEN=<random>`, `DATABASE_URL`, no `DOMAIN`.
2. `cp deploy/nginx/nginx.env.example /etc/softosites/nginx.env`, fill it (`chmod 600`), put the repo at `/opt/softosites`.
3. Wildcard cert: `set -a; . /etc/softosites/nginx.env; set +a; ACME_DNS=dns_cf CF_Token=... ./issue-wildcard-cert.sh` (plugin depends on who hosts softochain.com's DNS).
4. `./softosites-install-base.sh` (needs `PROVISION_ALLOW_IPS` from nginx.env), then check `https://aisitebuilder.softochain.com/admin`
   and FOSSBilling's "Test connection" button (a 403 there means the server's IP is missing from `PROVISION_ALLOW_IPS`).
5. `cp systemd/* /etc/systemd/system/ && systemctl enable --now softosites-nginx-sync.timer`; `apt install certbot` for custom domains.
6. Check where Hestia's nginx reads extra files: the scripts write `/etc/nginx/conf.d/softosites-*.conf` (override with `CONF_DIR`). Run `nginx -T | grep conf.d` to confirm that directory is included.
7. Hestia's nginx already listens on 80/443 for its own domains: our blocks use exact `server_name`s, so they only take their own hosts.

## Customer domain flow

Customer adds `shop.com` (Sites > Domain) -> ShopNex returns the A record (server IP) and TXT `_shopnex-challenge` -> customer sets DNS ->
status call verifies the TXT -> within about a minute `softosites-sync-domains.sh` issues the certificate (HTTP-01, needs the A record to point here)
and installs the block -> `https://shop.com` and `https://shop.com/site-admin` work. Removing the domain or terminating the shop removes block and certificate.
A domain whose certificate cannot be issued is retried every 15 minutes (`RETRY_AFTER`).

## Page cache and purge (storefront)

Two layers, both opt-in by the response's own `Cache-Control`, so nothing personal is ever shared:

1. **Storefront page cache** (in the storefront process, `templates/storefront/src/core/page-cache.ts`). Theme pages
   (home, collections, products, content pages, 404) are kept per host + URL + language/country cookies, fresh for
   5 minutes (`STOREFRONT_CACHE_FRESH_S`), then served stale for up to 24 h while they render again in the
   background. Answers carry `ETag` (a repeat visit is a `304`) and `x-cache: HIT|STALE|MISS`. `STOREFRONT_CACHE=off`
   turns it off.
2. **nginx microcache** (`cache.conf.template` → `conf.d/softosites-00-cache.conf`, `storefront-cache.inc.template` →
   `CACHE_SNIPPET`, included in the storefront `location /` only). The storefront sends
   `public, max-age=0, s-maxage=10, stale-while-revalidate=60` for those pages, so nginx keeps them 10 s and keeps
   serving while one request refreshes (`proxy_cache_use_stale updating`, `proxy_cache_background_update`,
   `proxy_cache_lock`). Key: `$scheme://$host$request_uri|language|country`. `X-Cache-Status` shows what happened.

Never cached by either: anything but GET/HEAD; a request with the `shopnex_customer` cookie (signed-in customer),
`?shopnex_preview=` (theme editor) or an `Authorization` header; `/account`, `/cart`, `/checkout`, `/api/*`, `/admin`
(the API and admin are proxied to the admin app, which has no `proxy_cache` at all); responses with `Set-Cookie`,
`private` or `no-store`; suspended / expired / deleted shop pages (`no-store`, `noindex`); errors. A new endpoint
(landing-page forms, visitor tracking under `/api/…`) is uncached unless it sends `public, s-maxage` itself; keep
tracking endpoints `no-store`.

**Purge.** ShopNex calls the storefront on loopback after every admin write (any non-GET admin procedure: theme
publish, products, pages, menus, settings), every completed checkout (stock), and every SoftoChain status change
(suspend, unsuspend, delete, plan change): `POST http://127.0.0.1:$STOREFRONT_PORT/shopnex/cache/purge` with
`Authorization: Bearer <token>` and `{"shopId":"…"}` (also accepted: `{"host":"…"}`, `{"all":true}`). The token is
`STOREFRONT_PURGE_TOKEN`, or, when unset, `sha256("shopnex-storefront-purge:" + SHOPNEX_SECRET)` on both sides, so no
new secret is needed. Without either the endpoint answers 404. nginx returns 404 for `/shopnex/cache/` from outside.
The nginx microcache is not purged (no purge module on stock nginx); its 10 s is the most a change can lag there.
Set `STOREFRONT_INTERNAL_URL` when the storefront runs in another container.

Manual purge from the server, e.g. after a deploy (token never printed):

```sh
podman exec softosites sh -c 'curl -s -X POST -H "authorization: Bearer ${STOREFRONT_PURGE_TOKEN:-$(printf %s "shopnex-storefront-purge:$SHOPNEX_SECRET" | sha256sum | cut -d" " -f1)}" -H "content-type: application/json" -d "{\"all\":true}" http://127.0.0.1:${STOREFRONT_PORT:-4321}/shopnex/cache/purge'
```

**Compression.** HestiaCP's `nginx.conf` already has `gzip on` in `http {}`; check it also has
`gzip_proxied any;` and `application/javascript application/json image/svg+xml` in `gzip_types` (proxied answers are
only compressed with `gzip_proxied`). Brotli needs the `ngx_brotli` module (not in stock nginx); if it is installed add
`brotli on; brotli_types <same types>;` to `http {}`. Theme assets with `?v=` are `max-age=31536000, immutable`.

**Verify on the server** (after install-base; nothing here is automatic):

```sh
curl -sI https://<shop>/ | grep -i -E 'cache-control|x-cache|etag|content-encoding'   # MISS, then HIT
curl -sI https://<shop>/account | grep -i cache-control                                  # private, no-store
curl -sI -H 'cookie: shopnex_customer=x' https://<shop>/ | grep -i x-cache-status         # BYPASS
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<shop>/shopnex/cache/purge      # 404
```

## Safety

Every nginx change is `nginx -t`-tested before reload and rolled back on failure. The sync refuses to remove more than 5 domains in one run
(`MAX_REMOVALS`, `FORCE=1` overrides), changes nothing when the list cannot be fetched or parsed, and never touches files it did not write (first line `# managed-by: softosites`).

## Tests

- Script logic, with fake nginx/certbot: `cd modules/softochain && npx tsx --test tests/nginx-scripts.test.ts` (needs bash).
- Real syntax check: `deploy/nginx/validate-with-container.sh` (podman/docker + openssl).
- Not covered anywhere yet: a real certificate issue, real reload on Hestia's nginx, traffic through the blocks to the containers.

## Live server notes & open hardening items (audit 2026-12-27)

- **Custom-domain blocker (`ACME_EMAIL`):** live `/etc/softosites/nginx.env` currently omits `ACME_EMAIL`, which causes `softosites-domain-add.sh:46` to exit 1 (`ACME_EMAIL is not set`) on the first verified customer domain. Set `ACME_EMAIL=support@softochain.com` (mode 600) before enabling customer custom domains.
- **Template drift:** live `/etc/softosites/nginx.env` sets `TEMPLATE_DIR=/etc/softosites/nginx-templates`, patched for HestiaCP IP-specific listens (`listen 156.67.26.202:80;` and `listen 156.67.26.202:443 ssl;`, no `http2`) and `|brand` in `custom-domain.conf.template`. Keep those patches in mind when updating `deploy/nginx/templates/`. Note that HestiaCP also listens on IPv6 `[2a02:c207:2365:395::1]:80/443`, so customer DNS instructions should stay A-record only (`156.67.26.202`).
- **Gateway TLS cert (`gw-*`):** `/etc/letsencrypt/live/softosites-gateways` covers only `gw-bkash`, `gw-pathao`, `gw-pos`, and `gw-sslcommerz`. New bundled apps (`gw-aamarpay`, `gw-steadfast`, `gw-redx`, `gw-stripe`, `gw-paypal`, gated `gw-nagad`) use `/etc/letsencrypt/live/aisitebuilder-wildcard/fullchain.pem` — see `deploy/quadlets/README.md` and `softosites-01-gateways.additions.conf.example`.
- **Hardening prepared in `softosites-02-hardening.conf.example`:** (1) `X-Robots-Tag: noindex, nofollow` on active `p<digits>.aisitebuilder.softochain.com` previews; (2) `CLIENT_IP_HEADER=x-real-ip` in `/etc/softosites/shopnex.env` to restore `builder-guard.ts` per-IP caps.
