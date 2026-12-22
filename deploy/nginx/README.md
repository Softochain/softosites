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

## Safety

Every nginx change is `nginx -t`-tested before reload and rolled back on failure. The sync refuses to remove more than 5 domains in one run
(`MAX_REMOVALS`, `FORCE=1` overrides), changes nothing when the list cannot be fetched or parsed, and never touches files it did not write (first line `# managed-by: softosites`).

## Tests

- Script logic, with fake nginx/certbot: `cd modules/softochain && npx tsx --test tests/nginx-scripts.test.ts` (needs bash).
- Real syntax check: `deploy/nginx/validate-with-container.sh` (podman/docker + openssl).
- Not covered anywhere yet: a real certificate issue, real reload on Hestia's nginx, traffic through the blocks to the containers.
