# SoftoSites Bundled App Quadlets (`deploy/quadlets`)

Prepared templates for deploying additional per-shop bundled apps on `sc-pay` (`156.67.26.202`) alongside the 4 already running (`bkash:5510`, `sslcommerz:5530`, `pathao:5400`, `pos:5800`). **Nothing here has been copied to the VPS or restarted yet.**

All apps are already present inside the live image `ghcr.io/softochain/softosites:d85bd8c2` with `/app/apps/<name>/node_modules/.bin/tsx` and their entrypoints. Tag `69fdded4` was NOT verified on GHCR (`podman manifest inspect` returned not-found/auth without VPS registry creds; `gh api` lacked `read:packages` scope), so templates pin `:d85bd8c2` until `:69fdded4` (or a newer commit) is pushed and pulled/loaded.

## Healthcheck Endpoint

Bundled apps do **NOT** expose `/health` (returns `404` on all live sidecars). Use:

```sh
curl -fsS http://127.0.0.1:<port>/.well-known/shopnex-app.json
```

Expected: HTTP `200` with `{"clientId":"app_<name>","publicKey":"...","appUrl":"https://gw-<name>.aisitebuilder.softochain.com"}`.

## Readiness & Rollout Waves

All 7 apps pass `tsc --noEmit` and unit tests inside `ghcr.io/softochain/softosites:d85bd8c2` (local `--network=none` run, 210/210 pass). None require global merchant credentials — every shop saves and seals its own credentials in `shop.data`. Each operator app needs one Ed25519 `<NAME>_APP_KEY` (`snxk_...`) in `/etc/softosites/gateways.env` and `<NAME>_APP_URL` in `/etc/softosites/shopnex.env`.

| App | Wave | Port | DB schema | Est. RSS | Verdict | Notes |
|---|---|---|---|---|---|---|
| `aamarpay` | Wave 1 | 5540 | none | ~25 MB | **Ready** | Official docs verified; hardcoded HTTPS hosts; 7/7 tests pass |
| `steadfast` | Wave 1 | 5500 | `app_steadfast` | ~59 MB | **Ready** | Matches live `pathao` (`verified:false` + UI banner); single host (no sandbox); 11/11 tests pass |
| `redx` | Wave 1 | 5600 | `app_redx` | ~59 MB | **Ready** | Matches live `pathao` (`verified:false` + UI banner); webhook unconfirmed (10m polling works); 9/9 tests pass |
| `stripe` | Wave 2 | 4600 | none | ~30-40 MB | **Ready (optional)** | Official `stripe` SDK; international cards; 94/94 tests pass |
| `paypal` | Wave 2 | 5300 | none | ~25-35 MB | **Ready (optional)** | Official REST API; international checkout; 78/78 tests pass |
| `nagad` | Wave 3 | 5520 | none | ~25 MB | **Gated** | Unverified community API (no public docs); optional `baseUrl` lacks `https://` + private-IP SSRF check; 6/6 tests pass |
| `paperfly` | Deferred | 5700 | `app_paperfly` | ~59 MB | **Do not deploy** | Undocumented stub (`requiresOptIn:true`); merchant `baseUrl` lacks private-IP SSRF check; 5/5 tests pass |

## VPS Headroom Check (snapshot 2026-12-27 18:41 CET)

- **CPU/load:** 4 vCPUs, load average `4.34 / 3.38 / 2.76` (~108% saturated at snapshot, driven mostly by Hestia PHP-FPM workers). Avoid rolling out all apps during peak traffic; roll out Wave 1 first and check load/RSS.
- **RAM:** `7.8 GiB` total, `3.6 GiB` used, `4.1 GiB` available (`4.4 GiB` buff/cache). Swap: `7.9 GiB` (`1.4 GiB` used: `1.3G` zram0 + `163.5M` swapfile).
- **Disk:** `96G` total, `40G` used, `57G` free (`42%`).
- **Existing sidecars:** `sslcommerz` 24.5 MB, `bkash` 25.5 MB, `pos` 30.8 MB, `pathao` 58.8 MB (`~139.6 MB` total RSS, `1 GB` combined `--memory=256m` caps).
- **Added RSS budget:** Wave 1 (`aamarpay` + `steadfast` + `redx`) ≈ `+143 MB` actual (`768 MB` cap). Wave 1 + Wave 2 (`+stripe +paypal`) ≈ `+205 MB` actual (`1.28 GB` cap). Wave 1–3 (`+nagad`) ≈ `+230 MB` actual (`1.54 GB` cap). Comfortably fits `4.1 GiB` available RAM; monitor `podman stats` and `softosites-db` connections after Wave 1 (each courier adds a `pg` Pool).
- **DNS & TLS:** Wildcard A record resolves all `gw-*.aisitebuilder.softochain.com` hosts to `156.67.26.202`. Cert `/etc/letsencrypt/live/softosites-gateways` covers ONLY `gw-bkash`, `gw-pathao`, `gw-pos`, `gw-sslcommerz`. All new `gw-*` vhosts use `/etc/letsencrypt/live/aisitebuilder-wildcard/fullchain.pem` (covers `*.aisitebuilder.softochain.com`, valid until `2027-03-24`, DNS-01 renewal).

## Rollout Procedure (Wave 1 example: `aamarpay`, `steadfast`, `redx`)

1. **Back up first** (never print env values):
   ```sh
   mkdir -p /root/backups/bd-apps-$(date +%Y%m%d)
   cp -a /etc/softosites/gateways.env /etc/softosites/shopnex.env /etc/softosites/nginx.env /root/backups/bd-apps-$(date +%Y%m%d)/
   cp -a /etc/nginx/conf.d/softosites-01-gateways.conf /root/backups/bd-apps-$(date +%Y%m%d)/
   cp -a /etc/containers/systemd/softosites-*.container /root/backups/bd-apps-$(date +%Y%m%d)/
   ```
2. **Generate per-app keys on the server (never commit or print):**
   ```sh
   gen_key() { node -e "crypto.subtle.generateKey('Ed25519',true,['sign']).then(async k=>console.log('snxk_'+Buffer.from(await crypto.subtle.exportKey('pkcs8',k.privateKey)).toString('base64url')))"; }
   for k in AAMARPAY_APP_KEY STEADFAST_APP_KEY REDX_APP_KEY; do
     grep -q "^${k}=" /etc/softosites/gateways.env || printf '%s=%s\n' "$k" "$(gen_key)" >> /etc/softosites/gateways.env
   done
   ```
   Each quadlet already sets `PORT`, `<NAME>_APP_URL`, and `SHOPNEX_INTERNAL_URL=http://softosites:3001` inline on its `Environment=` line (matching live `bkash`/`sslcommerz`/`pathao`/`pos` — required because `Containerfile.softosites` sets `ENV PORT=3000`). Append the matching URLs to `/etc/softosites/shopnex.env` so `registerBundledApps()` discovers them on startup:
   - `AAMARPAY_APP_URL=https://gw-aamarpay.aisitebuilder.softochain.com`
   - `STEADFAST_APP_URL=https://gw-steadfast.aisitebuilder.softochain.com`
   - `REDX_APP_URL=https://gw-redx.aisitebuilder.softochain.com`
   (Wave 2 adds `STRIPE_APP_KEY`/`STRIPE_APP_URL` and `PAYPAL_APP_KEY`/`PAYPAL_APP_URL` the same way.)
   > Security note: live `/etc/softosites/gateways.env` is shared by all sidecars, so every sidecar currently inherits every `*_APP_KEY` and `APP_DATABASE_URL`. Splitting into per-app env files (`/etc/softosites/apps/<name>.env`, mode `600`) is a clean follow-up to narrow blast radius.
3. **Install quadlets & start sidecars:**
   ```sh
   cp deploy/quadlets/softosites-{aamarpay,steadfast,redx}.container /etc/containers/systemd/
   systemctl daemon-reload
   systemctl enable --now softosites-aamarpay softosites-steadfast softosites-redx
   ```
4. **Probe loopback manifests (before touching nginx):**
   ```sh
   for p in 5540 5500 5600; do curl -fsS "http://127.0.0.1:${p}/.well-known/shopnex-app.json"; echo; done
   ```
5. **Add nginx vhosts (using `aisitebuilder-wildcard`):**
   Append the Wave 1 blocks from `deploy/nginx/softosites-01-gateways.additions.conf.example` to `/etc/nginx/conf.d/softosites-01-gateways.conf`, then:
   ```sh
   nginx -t && systemctl reload nginx
   ```
6. **Restart `softosites` so `registerBundledApps()` registers them** (Wait for a quiet window):
   ```sh
   systemctl restart softosites
   curl -fsS http://127.0.0.1:3001/api/healthz
   ```
7. **Verify public HTTPS, DB registration, and RAM/load:**
   ```sh
   for h in gw-aamarpay gw-steadfast gw-redx; do
     curl -fsS "https://${h}.aisitebuilder.softochain.com/.well-known/shopnex-app.json"; echo
   done
   podman exec softosites-db psql -U softosites -d softosites -c "SELECT client_id, name, app_url FROM apps ORDER BY client_id;"
   podman stats --no-stream; free -h; uptime
   ```

## Rollback Procedure

```sh
systemctl stop softosites-aamarpay softosites-steadfast softosites-redx
# Move (do NOT delete without human approval) or restore backup:
BAK=/root/backups/bd-apps-<YYYYMMDD>
cp -a "$BAK/softosites-01-gateways.conf" /etc/nginx/conf.d/softosites-01-gateways.conf
cp -a "$BAK/shopnex.env" /etc/softosites/shopnex.env
cp -a "$BAK/gateways.env" /etc/softosites/gateways.env
mv /etc/containers/systemd/softosites-{aamarpay,steadfast,redx}.container "$BAK/removed-quadlets/"
systemctl daemon-reload
nginx -t && systemctl reload nginx
systemctl restart softosites
```
(Schemas `app_steadfast` / `app_redx` and `apps` rows remain harmlessly dormant until human explicitly approves deletion.)
