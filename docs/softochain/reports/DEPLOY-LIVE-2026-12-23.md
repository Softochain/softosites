# SoftoSites live deploy — 2026-12-23

**Result: LIVE.** Platform/admin is at https://aisitebuilder.softochain.com. Shop subdomains are deployed but are not publicly
reachable until the owner adds one DNS record (see Owner actions). The SoftoSites products in FOSSBilling stay hidden.

| Item | Value |
|---|---|
| Server | 156.67.26.202 (HestiaCP, nginx 1.31.11, Podman 4.9.3, Ubuntu 24.04) |
| Deployed commit | `ed6ab6f8` = `fc883131` + lockfile fix (frozen `pnpm install` failed on modules/visitors and modules/softochain) |
| Image | `ghcr.io/softochain/softosites:ed6ab6f89f9b`, built on the server (1.72 GB) |
| Services | `softosites.service` (app, 127.0.0.1:3001 + :4321, 2 GB memory cap), `softosites-db.service` (postgres:17, volume `softosites-db`), both Podman quadlets in /etc/containers/systemd |
| Secrets | /etc/softosites/shopnex.env (mode 600), generated on the server and never printed |
| Live URLs | https://aisitebuilder.softochain.com/admin · https://aisitebuilder.softochain.com/api/healthz |
| TLS | Let's Encrypt (HTTP-01 webroot) for aisitebuilder.softochain.com, valid until 2027-03-22; renewal is handled by certbot.timer plus the softosites deploy hook |

## Pre-deploy state and backups
- Space and memory: 55 GB disk free, 7.8 GiB RAM (4.9 GiB available), 4 CPUs. Ports 3001 and 4321 were free.
- The existing containers (softobot_*, nuxbot, openmausbot) and all Hestia sites, PiPra, mail and DNS were not touched. nginx only had a graceful `nginx -t && nginx -s reload` after new files were added.
- Full backup in /root/predeploy-softosites-20261223 (426 MB): FOSSBilling and PiPra DB dumps, FOSSBilling files, /etc/nginx, Hestia conf, the softoboss web conf, and state snapshots (podman, ports, disk, memory, `nginx -T`, services).

## Changes made on the server
- nginx: /etc/nginx/conf.d/softosites-00-base.conf, softosites-00-cache.conf, /etc/nginx/softosites-proxy.inc and softosites-storefront-cache.inc. The templates were copied to /etc/softosites/nginx-templates and patched to `listen 156.67.26.202:80/443`. Hestia listens on the IP itself, so plain `listen 80` blocks would never be selected. There are no IPv6 listens because the domain has no AAAA record.
- The fresh install's first-run setup could have been claimed by anyone. It is now locked: `/admin/setup` only answers from 127.0.0.1. The owner account was created on the server, and its credentials are in /etc/softosites/owner-admin.txt (mode 600).
- FOSSBilling 0.8.9: the Sites module was installed and activated (extension id 29). Its settings: url=https://aisitebuilder.softochain.com, **enabled=false**, rollout=allowlist, shared HMAC secret set. Connection test: `{"ok":true,"version":"1.0.0"}`. Three products were created, all **disabled, hidden and without a price**: 32 "Business Site", 33 "Online Store", 34 "Store Pro". No existing product, price, gateway or customer was changed.
- Email verification setting: it has no stored value, so FOSSBilling's default applies (not required). It was left unchanged; that is the owner's call.
- PROVISION_ALLOW_IPS = `127.0.0.1 ::1 156.67.26.202`. From outside, /api/softochain/ping answers 403.

## Two cache bugs found and fixed (also committed to the template)
1. Hestia's nginx.conf sets `proxy_ignore_headers Cache-Control Expires` and `proxy_cache_valid any 1d` globally, so no-store pages, 404s and redirects were cached for a day. Fix: `proxy_ignore_headers X-Accel-Charset; proxy_cache_valid any 0s;` in storefront-cache.inc.
2. With `proxy_cache_background_update on`, a suspended shop kept serving its cached normal page indefinitely (STALE). The origin's 403 no-store answer was never stored, so the stale copy was never replaced. Fix: `proxy_cache_background_update off`. Checked: 11 s after suspend nginx serves 403 noindex (EXPIRED); 11 s after unsuspend it serves 200 REVALIDATED, then HIT.

## Smoke test (real requests, 2026-12-22/23)
Shop subdomains were tested with `curl --resolve …:156.67.26.202 -k`, because DNS for `*.aisitebuilder` does not exist yet.

| Check | Result |
|---|---|
| healthz | `GET /api/healthz` → 200 `{"ok":true}`; the container health check reports healthy |
| Admin over HTTPS | `/admin` → 307 `/admin/login?next=%2Fadmin`; HTTP → 301 HTTPS |
| Signed provisioning | create (trial, slug p990001) → activate plan `store` slug `smoketest` → status active |
| Storefront | 200, title "Smoke Test Shop", 10.8 KB; nginx MISS → HIT; customer cookie → BYPASS; /account 302 and not cached |
| Purge | internal `POST /shopnex/cache/purge` → 200 `{"purged":1}`; wrong token → 401; public POST → 404 |
| Landing page | product created through the admin API; page from template `single-offer`; published; `GET /api/lp/smoke-offer` → 200, 29 KB, title "Smoke Tee" |
| COD order | `POST /api/lp/smoke-offer/order` → 200, orderNumber 1001, 50000 cents BDT, paymentUrl null (cash on delivery) |
| Visitor tracking | `POST /api/visitors/hit` → 204; row stored (device mobile; country empty because no GeoIP DB is set) |
| Suspend | storefront → 403 "temporarily closed" + noindex; admin write → 403 `shop_suspended`, readOnly: true; admin read → 200; after unsuspend, write → 200 |
| SSO from FOSSBilling | signed token → 302 /admin with session cookie; replayed token → 401 (`sso refused reason=replayed`); admin page 200 |
| Customer email | No SMTP is configured, so the notification step checks first and skips sending. Nothing was sent to anyone. Delivery itself is **unverified** until SMTP is added |
| Test shop cleanup | terminated → status `deleted`, storefront 404. The API refuses a hard delete of a non-preview shop, so its rows remain under the app's normal retention |
| Lighthouse mobile | **Not run**: shop hosts have no public DNS or valid certificate yet |

## Backups and timers
- `softosites-backup.timer` (daily 02:30 server time): first run OK. Local copy in /var/backups/softosites/daily/20261222T191746Z (db.dump, data.tar.gz, SHA256SUMS, MANIFEST); Drive mirror to `gdrive_full:SoftoChain-Backup/05-SoftoSites` done (an existing rclone remote).
- `softosites-healthcheck.timer`: "all checks passed". `softosites-nginx-sync.timer`: OK. `softosites-restore-test.timer`: first run 2027-01-01.
- Cert hook: /etc/letsencrypt/renewal-hooks/deploy/softosites-reload.sh, `--check` all ok.
- Alerts go to support@softochain.com (/etc/softosites/ops.env).

## Owner actions
1. **DNS at Spaceship**: add an A record `*.aisitebuilder` → `156.67.26.202`. Then a wildcard certificate is needed through DNS-01: either a Spaceship API key for certbot, or a manual `_acme-challenge.aisitebuilder` TXT record. Until then shop subdomains do not work publicly.
2. Sign in at https://aisitebuilder.softochain.com/admin as admin@softochain.com and change the password. The generated password is in /etc/softosites/owner-admin.txt on the server.
3. AI is disabled: add the Gemini/Groq keys to /etc/softosites/shopnex.env on the server (never in chat), then `systemctl restart softosites`.
4. Real emails: set `SHOPNEX_SMTP_URL` and `SHOPNEX_MAIL_FROM` in the same file.
5. Optional: a GeoIP database (`VISITORS_GEOIP_DB`) for visitor countries.
6. Launch: set prices and unhide/enable products 32–34, then set the Sites module to enabled with an allowlist (start with your own client id).
7. Email verification is currently not required (FOSSBilling default). Change it only if you want it.

## Rollback
```
systemctl disable --now softosites-backup.timer softosites-healthcheck.timer softosites-restore-test.timer softosites-nginx-sync.timer
systemctl stop softosites softosites-db
rm /etc/nginx/conf.d/softosites-00-base.conf /etc/nginx/conf.d/softosites-00-cache.conf
nginx -t && nginx -s reload
```
FOSSBilling: set the Sites module to disabled (or deactivate it in Extensions). DB/file backups from before the deploy are in /root/predeploy-softosites-20261223. The data volumes `softosites-data` and `softosites-db` are kept unless removed with `podman volume rm`.
