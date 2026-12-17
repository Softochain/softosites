## Why
PLAN item **A6**. Caddy on-demand TLS issues a certificate for any host unless told otherwise. It must ask ShopNex first,
and ShopNex must say yes only for hosts that are real (subdomain of a live/preview shop, or a verified custom domain),
or anyone could make us request certificates for any name (rate limits, abuse).

## What changes
- `GET /api/tls/allowed?domain=<host>`: 200 for `<slug>.ROOT_DOMAIN` of a non-deleted shop, a verified custom domain of a
  non-deleted shop, and the app host itself; 404 otherwise. Optional `?token=` check against `TLS_ASK_TOKEN` when set.
- `deploy/Caddyfile.shops` (and the other Caddyfiles that serve shops): `on_demand_tls { ask http://app:3000/api/tls/allowed }`.

## Core patch? Caddyfile only (deploy config, listed in PATCHES.md); the endpoint is in the new module.
