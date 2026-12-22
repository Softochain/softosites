# @shopnex/visitors — first-party visitor analytics

Built-in visitor analytics for every storefront and landing page, with no third-party tracking service: who is on
the site right now (IP, country, region, city, device, browser, page, source, time on site), daily history (visitors,
page views, sessions, top pages, sources and UTM campaigns, countries, devices) and which visits turned into orders.

## How it works

| Piece | Where |
| --- | --- |
| Tracker (1.7 KB, ~1 KB gzipped) — `sendBeacon`, no cookies, anonymous visitor id in localStorage, session id in sessionStorage (new after 30 min idle), heartbeat every 30 s while visible, `window.softoTrack(event, value)` | `src/tracker.ts`, served at `GET /api/visitors/t.js`, added to every page head by `templates/storefront/src/core/theme.ts` (`defer`, not in the theme editor preview) |
| Ingest — `POST /api/visitors/hit`, always `Cache-Control: no-store`, 204 | `src/routes.ts` |
| Bot filter, device / OS / browser | `src/ua.ts` (local regexes, includes Facebook / Instagram / TikTok in-app browsers) |
| Country / region / city | `src/geoip.ts` — our own reader for a local `.mmdb` file; no online lookups |
| Client IP, source / UTM / click ids, payload validation | `src/request.ts` |
| Rate limits (per IP and per visitor id) | `src/rate-limit.ts` |
| Batched writes (every 2 s or 500 rows) | `src/store.ts` |
| Live presence + stream to the admin | `src/live.ts`, `admin.visitors.live` (oRPC event stream) |
| Rollups, retention, order linking | `src/jobs.ts` |
| Admin API | `src/visitors.router.ts` → `admin.visitors.*` |
| Admin pages | `apps/admin-ui/src/routes/admin/visitors*.tsx` (Live, History, Settings) |

Tables: `visitor_hits` (raw, kept `retention_days`, default 30), `visitor_daily` (per-day rollups by dimension, kept
for good), `visitor_settings` (per shop: enabled, mask IP, retention, timezone), `visitor_conversions` (order → visit).

The page HTML carries nothing about the visitor, so the HTML page cache keeps working; the tracker script is cached
for an hour; the hit endpoint is never cached.

### Events from landing pages

Pages call `window.softoTrack('lead')` or `window.softoTrack('add_to_cart', 99900)` (value in the shop currency's
minor units). A stub in the page head queues calls made before the tracker loads. Event names: lower case, digits
and `_`, at most 40 characters; the shared list is `docs/softochain/TRACKING-EVENTS.md`.

### Orders

The tracker sends the storefront cart id (`localStorage['shopnex-cart']`). Every minute, orders of the last two days
whose cart was seen on a visit are linked to that visit's first-touch source and campaign (`visitor_conversions`).

## GeoIP database (download and update)

The ingest reads a local MaxMind-format file. Without one everything still works and location shows "Unknown".

**DB-IP IP to City Lite** (recommended; free, no account, CC BY 4.0):

```sh
sh modules/visitors/scripts/geoip-update.sh          # -> data/geoip/dbip-city-lite.mmdb
```

Run it monthly from cron (DB-IP publishes on the 1st); the server picks up the new file within a minute, no restart:

```cron
17 4 2 * *  cd /srv/softosites && sh modules/visitors/scripts/geoip-update.sh >> /var/log/geoip-update.log 2>&1
```

The licence requires credit where the data is shown: the dashboard footer says "IP geolocation by DB-IP" with a
link to https://db-ip.com. Keep it.

**MaxMind GeoLite2-City** works too (free account and licence key; download `GeoLite2-City.mmdb` with
`geoipupdate`) — point `VISITORS_GEOIP_DB` at the file.

In Docker, mount the folder (`./data/geoip:/app/data/geoip:ro`) or set `VISITORS_GEOIP_DB` to the mounted path.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `VISITORS_GEOIP_DB` | `data/geoip/dbip-city-lite.mmdb` | the `.mmdb` file |
| `VISITORS_TRUSTED_HOPS` | `1` | how many proxies in front of the app append to `X-Forwarded-For`: `1` for our nginx, `2` with Cloudflare in front of nginx, `0` when there is no proxy (no IP is recorded) |
| `VISITORS_RATE_IP_BURST` / `VISITORS_RATE_IP_PER_MIN` | 120 / 600 | per client IP (generous: mobile carriers put many phones behind one address) |
| `VISITORS_RATE_VISITOR_BURST` / `VISITORS_RATE_VISITOR_PER_MIN` | 30 / 60 | per anonymous visitor id |
| `VISITORS_JOBS` | on | `off` stops the background rollup / retention / order-link jobs (tests) |

**Client IP trust.** nginx appends the connecting address to `X-Forwarded-For`; only the rightmost
`VISITORS_TRUSTED_HOPS` entries are believed, so a visitor cannot fake their address by sending the header. This is
only true when the app's port is reachable from the proxy alone — compose publishes it on `127.0.0.1`; keep it so.

Live presence and rate limits live in the API process's memory (one app process in production). With several
processes each would see its own share.

## Load test

`bench/server.ts` serves the real ingest route on the embedded database (or `DATABASE_URL`) with a small generated
GeoIP file; `GET /api/bench/stats` reports the rows stored, so lost hits show up.

```sh
node ../../node_modules/tsx/dist/cli.mjs bench/server.ts      # :3999, host shop.bench.test
npx autocannon -c 100 -d 20 -m POST -H host=shop.bench.test -H origin=https://shop.bench.test \
  -H x-forwarded-for=103.4.145.2 -b '{"k":"pv","u":"https://shop.bench.test/","v":"abcdefgh12","s":"sabcdefgh12"}' \
  http://127.0.0.1:3999/api/visitors/hit
```

Measured 2026-12-22 on a Windows dev machine, Node 24, embedded PGlite (the database runs in the same thread as the
server, so this is a floor; a separate Postgres takes the writes off the event loop). 100 connections, every request a
different visitor from 1,000 IPs, 20 s:

| run | req/s avg | p50 latency | p99 latency | responses | stored |
| --- | --- | --- | --- | --- | --- |
| 1 | 1,020 | 71 ms | 305 ms | 20,403 × 204 | all, all geo-located |
| 2 | 1,225 | 54 ms | 280 ms | 24,499 × 204 | all, all geo-located |

One IP flooding with 50 connections for 10 s: 219 accepted (burst 120 + 10/s), 55,037 answered 429 at ~5,500 req/s.

## Privacy

- No cookies, no fingerprinting, nothing shared with a third party; data stays in the shop's database.
- The shop owner and admins see full IP addresses; staff members with the "member" role always see masked ones.
  **Settings → Visitors → Mask IP addresses** stores and shows only the network part (`103.4.145.0`).
- Raw visits are deleted after the retention period (default 30 days, 2–400); daily totals stay.
- Automated browsers (`navigator.webdriver`) and known bots are never stored.

Suggested text for the shop's privacy policy (shown in Settings → Visitors with a copy button):

> We use our own privacy-friendly analytics to understand how visitors use this site. When you visit, we record the
> pages you view, the site or ad that brought you here, your browser and device type, screen size, and your IP
> address with the approximate location derived from it (country, region and city). We do not use cookies for this;
> a random identifier is kept in your browser's local storage so repeat visits can be counted. This information is
> stored on our own servers, is not shared with third parties, and detailed records are deleted after 30 days.
