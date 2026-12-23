# SoftoSites storefront — Speed v2 ("SPA-fast") task plan

For: any coding agent (e.g. Google Antigravity). Date: 2026-12-23.
Goal: https://demo.aisitebuilder.softochain.com must feel like a SPA — page-to-page navigation < 300 ms perceived, mobile Lighthouse ≥ 90, LCP < 2.5 s on 4G from Bangladesh.

## 0. Setup (already done)

- Repo: `K:\SoftoSites` (GitHub `Softochain/...`, base branch `softochain`).
- Worktree ready: `K:\SS-perf-v2`, branch `perf/v2` from `origin/softochain` (751bdda7). `node_modules` and `templates/storefront/node_modules` are junctions to `K:\SoftoSites\...`.
  - **Never** delete the worktree with a recursive delete/robocopy (it follows junctions and wipes the main checkout). Remove junctions with `rmdir`, then `git worktree remove`.
- Push to `origin perf/v2` only. Never push to `upstream`. Do not deploy; the release lead deploys.
- Read first: `docs/softochain/reports/PERF-SEO-STOREFRONT.md` (previous perf work: page cache, nginx microcache, speculation rules, view transitions, srcset).

## 1. Code map

| What | Where |
|---|---|
| Storefront app (Astro SSR + Liquid themes) | `templates/storefront/` |
| Request pipeline, cache headers | `templates/storefront/src/middleware.ts` |
| In-process page cache + purge | `src/core/page-cache.ts`, route `POST /shopnex/cache/purge` |
| HTML post-processing (lazy, fetchpriority, srcset) | `src/core/html-perf.ts` |
| Head injection (speculation rules, view transitions, scripts) | `src/core/theme.ts` |
| Pixels / marketing / tracking scripts | `src/core/marketing.ts`, `track-script.ts`, `consent-script.ts` |
| Themes | `templates/storefront/themes/{hydrogen,ks-bootshop,maison,shopco,storeplate}` (demo uses **ks-bootshop**) |
| Purge caller from admin | `modules/rpc/src/storefront-purge.ts` |
| nginx templates | `deploy/nginx/templates/{cache.conf,storefront-cache.inc,proxy.inc,custom-domain.conf}.template`, `deploy/nginx/README.md`, validate with `deploy/nginx/validate-with-container.sh` |
| Server | 156.67.26.202, HestiaCP + nginx + Podman. SSH root via `C:\Windows\System32\OpenSSH\ssh.exe`. |

## 2. Measured problems (2026-12-23, from Bangladesh)

- TCP 0.23 s, TLS 0.46 s, **TTFB 0.63–0.83 s even on cache HIT** → mostly network distance to the server. Only a CDN/edge fixes this (task 6).
- Hero images are raw JPG: hero-1 303 KB, hero-2 151 KB, hero-3 168 KB, media 70 KB; 1.2–1.8 s each.
- Render-blocking: Google Fonts CSS (external, 2 extra origins), `vendor-bootstrap.min.css` + `shopnex.css`.
- Every navigation is a full page load (speculation rules work only in Chromium).
- HTML 28 KB; nginx gzip only, no Brotli; HTTP/1.1 seen on plain curl (check h2/h3).

## 3. Tasks (do in order, one commit each)

### Task 1 — Baseline measurement
- Install Lighthouse in its own folder (`mkdir G:\Offload\lhtool; npm init -y; npm i lighthouse@12`) — `npx -y lighthouse` failed with "Invalid Version" from the cwd.
- Run mobile, simulated throttling on: `/`, `/collections/best-sellers`, `/products/leather-jacket`. Record Perf score, FCP, LCP, TBT, CLS, SI, TTFB, total bytes in `docs/softochain/reports/PERF-V2.md`.
- Also measure click-to-next-page time (Chrome DevTools Performance or a Playwright script: click link → `load`/LCP of next page).

### Task 2 — Image pipeline (biggest win)
- Add an image endpoint in the storefront: `GET /shopnex/img?src=<path>&w=<width>&f=<avif|webp|jpeg>&q=` using `sharp` (whitelist widths 160/320/480/640/768/1024/1280/1600/2000; only same-origin theme assets and `/api/files/*`; reject other hosts — SSRF).
  - Cache generated files on disk (`/var/cache/softosites/img/<hash>`) and send `Cache-Control: public, max-age=31536000, immutable`, `Vary: Accept` if negotiating by Accept.
  - Alternative: nginx `image_filter` + `proxy_cache` (no AVIF support — prefer sharp).
- In `html-perf.ts`: rewrite every theme/product `<img>` to `<picture>` with AVIF + WebP `srcset` + `sizes`, keep the original as fallback `<img>`.
- Add `width`/`height` (read real dimensions via sharp metadata, cache them) to stop CLS.
- LQIP: tiny blurred base64 (≤ 1 KB) as `background-image` on the LCP image only.
- LCP image: `<link rel="preload" as="image" imagesrcset=... imagesizes=... fetchpriority="high">` in `<head>`; never lazy.
- Target: hero ≤ 60 KB on a 412 px mobile viewport.
- Tests: unit tests for URL rewriting and the SSRF whitelist.

### Task 3 — Real SPA navigation for all browsers
Build one small vanilla script (≤ 6 KB gzip, no framework), injected by `theme.ts` on all themes, off in theme preview:
- Intercept same-origin `<a>` clicks (skip: modifier keys, `target`, `download`, `data-no-spa`, `/account* /cart* /checkout* /api/* /admin*`, hash-only links).
- Prefetch next page HTML on `pointerover`/`touchstart` (65 ms delay) and when links enter the viewport (IntersectionObserver, idle, max 4 concurrent, skip on `saveData`/2G). Keep an in-memory LRU (≈ 20 pages, 5-min TTL).
- On click: `fetch` (or use the prefetched copy) → `DOMParser` → replace `<main>` (or theme-defined `[data-spa-root]`), update `<title>`, meta description, canonical, JSON-LD, `<html lang>`; run swap inside `document.startViewTransition()` when available.
- `history.pushState`, handle `popstate`, save/restore scroll per entry; focus `<main>` for a11y.
- Re-run page scripts: dispatch `spa:load` event; re-execute inline scripts inside the new main; theme JS (`themes/*/assets/theme.js`) must init on `spa:load` too (refactor init into a function).
- Fire a page_view to marketing/track script after each swap (GA4/Meta/TikTok/visitor tracking) — must not double count.
- Any error / non-200 / non-HTML → `location.href = url` (full load fallback).
- Header, cart count, cart drawer stay mounted (outside `<main>`).
- Add-to-cart without reload: submit product form via `fetch` to the cart API, update the cart drawer/count, open drawer. Show skeletons while loading.
- bfcache: no `unload` handlers, no `Cache-Control: no-store` on theme pages; verify in DevTools → Application → Back/forward cache.
- Keep server-rendered HTML for SEO (no change to URLs).
- Playwright e2e: navigate home → collection → product → back; check URL, title, scroll restore, cart count kept, no full reload (`performance.navigation` entries count).

### Task 4 — Critical rendering path
- Self-host theme fonts (download woff2 into theme assets), `font-display: swap`, `<link rel=preload>` for the 1–2 above-fold fonts; remove the Google Fonts stylesheet and both preconnects.
- Critical CSS per theme: generate at build time (e.g. `critters`/`beasties`) for home/collection/product templates, inline it, load the full CSS with `media="print" onload="this.media='all'"` + `<noscript>` fallback.
- JS: `vendor-bootstrap.bundle.min.js` → only the parts ks-bootshop uses, or `defer` + load after interaction. All theme JS `defer`/`type=module`.
- Third-party/pixels: verify they load only after idle/first interaction (marketing.ts); `t.js` visitor tracking `defer` + `requestIdleCallback`.
- nginx: Brotli (`ngx_brotli`) if the module can be installed, else pre-compressed `.br`/`.gz` assets with `gzip_static`; check `nginx -V` for `--with-http_v3_module` → enable HTTP/3 (`listen 443 quic reuseport; add_header Alt-Svc 'h3=":443"; ma=86400';`, open UDP 443). If unsupported, document. Enable HTTP/2. 103 Early Hints only if nginx ≥ 1.29 supports it, else skip (HTTP/2 push is dead).
- Validate every nginx change with `deploy/nginx/validate-with-container.sh`.

### Task 5 — CDN-ready storefront
- Headers on theme pages: `Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=86400`, `CDN-Cache-Control` / `Cloudflare-CDN-Cache-Control`, `Cache-Tag: shop-<id>, page-<type>, product-<id>`, `Vary: Accept-Encoding` only (language/country cookie → bypass CDN cache or move into URL).
- Never CDN-cache: cart, checkout, account, api, admin, preview, logged-in cookie (`shopnex_customer`) → `private, no-store`.
- Extend purge: in `page-cache.ts` purge flow and `modules/rpc/src/storefront-purge.ts`, also call Cloudflare `POST /zones/{zone}/purge_cache` with `tags` (Enterprise) or `files`/`hosts` (Free/Pro) when `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ZONE_ID` are set; inactive without them; never throw; unit tests with a mocked fetch.
- Write `docs/softochain/CDN-SETUP.md`:
  1. Add `softochain.com` to Cloudflare (Free), change nameservers at Spaceship.
  2. Proxy (orange cloud) `aisitebuilder.softochain.com` + `*.aisitebuilder.softochain.com`; SSL mode Full (strict); keep origin certs.
  3. Cache Rule: hostnames above, exclude `/cart* /checkout* /account* /api/* /admin* /shopnex/cache/*`, respect origin headers, cookie `shopnex_customer` → bypass.
  4. Turn on Brotli, HTTP/3, Early Hints, Tiered cache; Polish/Mirage optional (Pro).
  5. Customer custom domains: Cloudflare for SaaS custom hostnames (fallback origin = `shops.aisitebuilder.softochain.com`, customers CNAME to it; first 100 hostnames free, then $0.10/hostname/month).
  6. Create API token (Zone.Cache Purge) → set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID` in the storefront env.
  - Expected: Cloudflare has edges in Dhaka; cached TTFB from BD ~30–80 ms instead of 630–830 ms (verify after setup).
  - Alternatives: BunnyCDN (~$1/month at low traffic, Asia PoPs), or a Singapore edge VPS running nginx cache (≈ $5–6/month; ~50 ms from BD).

### Task 6 — Re-measure and report
- Repeat Task 1 locally and on staging after the release lead deploys; fill before/after table in `docs/softochain/reports/PERF-V2.md` with real numbers only.
- Run existing tests: `cd templates/storefront && pnpm test` (49 theme-block tests fail on Windows only due to `/G:/` paths — known), `modules/rpc` tests, nginx validate.

## 4. Done when
- [ ] Mobile Lighthouse ≥ 90 on home/collection/product (ks-bootshop and at least one more theme).
- [ ] Hero ≤ 60 KB on mobile, served as AVIF/WebP, CLS < 0.05.
- [ ] Link click → new page painted in < 300 ms (prefetched) in Chrome, Safari and Firefox; back button restores scroll; cart state kept; add-to-cart without reload.
- [ ] No render-blocking third-party CSS/fonts; pixels load after interaction/idle.
- [ ] CDN headers + Cloudflare purge client (inactive without creds) + `CDN-SETUP.md`.
- [ ] Tests pass, one commit per task, branch `perf/v2` pushed to origin, report with real before/after numbers.

## 5. Single biggest win for the owner (no code)
Putting the site behind Cloudflare (Task 5 steps 1–4) removes ~0.5–0.7 s TTFB per page from Bangladesh. Code tasks 2–3 fix weight and navigation feel; only a CDN fixes distance.
