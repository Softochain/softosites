# Storefront performance, SPA feel, SEO and mobile — report

Branch work: `perf/storefront2`, merged into `softochain`. Date: 2026-12-22.

## What changed

### 1. ISR-like caching (two layers)

| Layer | Where | Fresh | Stale served while refreshing | Purge |
|---|---|---|---|---|
| In-process page cache (LRU, 5,000 pages / 200 MB default) | `templates/storefront/src/core/page-cache.ts`, `src/middleware.ts` | 5 min (`STOREFRONT_CACHE_FRESH_S`) | up to 24 h, one background refresh per key | yes, per shop / host / all |
| nginx microcache (`proxy_cache softosites_pages`) | `deploy/nginx/templates/storefront-cache.inc.template`, `cache.conf.template` | 10 s (`s-maxage=10`) | 60 s (`stale-while-revalidate=60`, `use_stale updating`, `background_update on`, `lock on`) | no (expires in 10 s) |

- Theme pages send `Cache-Control: public, max-age=0, s-maxage=10, stale-while-revalidate=60`. Browsers always revalidate; ETag/304 is supported.
- **Never cached (either layer):**
  - `/account*`, `/cart*`, `/checkout*`, `/api/*`, `/admin*`, `/shopnex/*`, `/localization*`;
  - theme preview (`?shopnex_preview`), which also gets `private, no-store` and `X-Robots-Tag: noindex`;
  - requests with the `shopnex_customer` cookie or an `Authorization` header;
  - responses with `Set-Cookie`;
  - any status except 200/404;
  - closed shops (suspended 403, expired 410, deleted 404, unknown host). These already sent `no-store` and still do.
- Cache key: host + path + sorted query string + the `shopnex_language` / `shopnex_country` cookies (the only inputs that change the HTML; the cart is client-side). Query strings over 512 characters skip the cache.
- nginx stores only what the storefront marks public. Anything new (landing pages, visitor tracking) stays uncached unless it opts in. `/api/visitors/*` goes to the admin upstream, which has no cache include.
- `X-Cache-Status` (nginx) and `x-cache: HIT|STALE|MISS` plus `age` (storefront) are visible for checking.

**Purge**

The storefront exposes `POST /shopnex/cache/purge`, protected by a bearer token. It has to be token-protected; the body is `{"shopId"}`, `{"host"}` or `{"all":true}`.

- **Token:** `STOREFRONT_PURGE_TOKEN`, or derived as sha256(`shopnex-storefront-purge:` + `SHOPNEX_SECRET`). Both processes in the container already share `SHOPNEX_SECRET`, so nothing needs configuring. The token is compared in constant time.
- **Called by ShopNex** (`modules/rpc/src/storefront-purge.ts`), debounced to 300 ms per shop, with a 3 s timeout. Failures are logged and never thrown.
  - after every successful non-GET admin / token-API call (theme publish, product, page, menu, settings, …);
  - after every lifecycle change: activate, suspend, unsuspend, terminate, restore, changePlan, extendPreview, deletePreview, sweepExpired, purgeTerminated, purgeExpiredPreviews;
  - after a completed checkout (stock changes).
- **Blocked publicly:** nginx (`location ^~ /shopnex/cache/ { return 404; }`) and Caddy (`handle /shopnex/cache/*` → 404).

**Not done / limits**

- nginx's 10 s microcache is not purged; a change shows within ≤10 s, up to 70 s for a stale hit during an update.
- The in-process cache is per storefront process. With several replicas, each would need the purge, but today there is one.

### 2. SPA feel

No JS framework was added. Every theme keeps its own scripts and plain links.

- **Speculation Rules:** `prefetch`, eagerness `moderate` (hover/touch), document links only. Excluded: account/cart/checkout/api/admin, `nofollow`, `target=_blank`, `download` and `data-no-prefetch`.
- **Fallback for Safari/Firefox:** a 0.6 KB inline script adds `<link rel=prefetch>` on hover or touchstart. It is same-origin only and skips the same exclusions.
- **Cross-document view transitions:** `@view-transition { navigation: auto }`. They respect `prefers-reduced-motion`.
- **Cart:** state lives in the themes' existing localStorage/cookie stores. Every navigation is still a real page load, so cart state and theme scripts behave exactly as before. Without JS, links are plain links.
- **Prefetch timing:** the shared cache makes prefetched pages cheap for the server, and a prefetch is fresh for 5 minutes (browser prefetch cache).
- **Theme preview:** none of the above is emitted there.

### 3. Assets and images

`optimizeImages()` runs on the rendered theme HTML:

- **LCP image:** the first `<img>` in `<main>` gets `fetchpriority="high"`, unless the theme set `loading` or `fetchpriority` itself.
- **Later images** get `loading="lazy"` and `decoding="async"`.
- **srcset:** `/api/files/...?...width=N` images get one (360–2000 px widths ≤ N) plus `sizes`, so phones download 360/540/720 px files instead of the desktop size.
- **Not added generically:** `width`/`height`. The aspect ratio isn't known from the HTML; the themes already reserve space with aspect-ratio containers, which keeps CLS low.

Existing behaviour, verified unchanged:

- Theme assets are served from `/shopnex/assets/<theme>/<version>/…` with `immutable`.
- Compression comes from nginx `gzip on` (HestiaCP default). A second `gzip` directive would fail `nginx -t`, so none was added.
- Brotli needs the `ngx_brotli` module, which is optional and documented in `deploy/nginx/README.md`.

### 4. SEO

Already present before this work: SSR HTML, a unique title/description per template, a canonical without query parameters (filters/sort/page do not create duplicates), OG/Twitter, Product+Offer and BreadcrumbList JSON-LD, `noindex` on search/404/account/preview, sitemap.xml/robots.txt per shop, and correct 404/410/403 codes for closed shops.

Added:

- `Organization` JSON-LD on the home page next to `WebSite` (with SearchAction).
- `og:locale` from the page language (`pt-br` → `pt_BR`).
- `twitter:site`.
- `X-Robots-Tag: noindex` on preview responses, plus the meta tag.
- **Extension point for modules/marketing:** `registerSeoProvider((ctx) => SeoExtras)`. It can add organization logo/sameAs/email/phone, `twitter:site`, extra JSON-LD and extra meta tags without touching the themes or `seo.ts`.

**hreflang: not applicable.** The language is chosen by cookie on the same URL; there are no per-language URLs, so there is nothing to point hreflang at. If per-language paths are added later, the canonical/hreflang code is the place to do it.

### 5. Mobile

- **Sticky Add to cart on product pages (< 768 px), all 5 themes.** A theme-agnostic bar appears when the theme's own button (`[data-product-form] [data-add-to-cart]` / `[data-add-to-bag]`, present in all 5 themes) scrolls out of view.
  - It clicks the original button, so variant choice, validation and cart drawers stay the theme's.
  - It mirrors label, price and disabled state.
  - Tap target ≥ 48 px; it respects the safe-area inset; it is `inert` while hidden.
- **Admin UI at phone width:** `DataTable` (orders, products, customers, … every list) becomes a card list below `md`: title, labelled fields, a 44 px checkbox target, and the bulk-action bar on top. The sidebar was already a drawer (Sheet) on mobile.
- **Not verified visually:** horizontal scroll and touch targets on the 5 themes at 360/390 px. This needs a running shop (see Measurement). The themes' CSS already uses `overflow-x: clip` on a top-level wrapper (hydrogen, maison, shopco) and Bootstrap containers (ks-bootshop, storeplate).

## Tests and checks (real results)

| Check | Result |
|---|---|
| Storefront `pnpm test` (tsx --test) | 179 tests: **130 pass, 49 fail**. All 49 failures are the existing theme-block tests in 8 files that build paths with `new URL(...).pathname`, which gives `/G:/...` on Windows (`ENOENT: Failed to lookup "sections/..." in "/G:/..."`). They are unrelated to this work: patching the path locally (not committed) left only the same Windows bug in `footer-blocks.test.ts`. They should pass on Linux/CI. |
| New storefront tests (page-cache, html-perf, homepage structured data) | **31/31 pass** |
| `astro check` | **Could not run.** The `@astrojs/astro2tsx` WASM loader crashes (`this.bridge.setLastError is not a function`, an emnapi version mismatch in this install). |
| `tsc --noEmit` on the storefront instead | **0 errors in changed code.** The only remaining errors are the Astro virtual-module types that `astro sync` would generate (`astro:middleware`, `import.meta.env.DEV`), present in untouched files too. |
| `modules/rpc` tests (incl. new storefront-purge tests) | **27/27 pass** |
| `modules/rpc` `tsc` | Errors only from `drizzle-orm` not linked in `modules/core`/`modules/kit` (partial install); none in rpc code |
| `modules/softochain` `nginx-scripts.test.ts` (updated for the cache files) | **15/15 pass** |
| Other `modules/softochain` / `modules/storefront` tests | **Not run:** they need `pg` and the full workspace install, which did not finish (below) |
| Real `nginx -t` (`deploy/nginx/validate-with-container.sh`, nginx:stable-alpine in podman) | **Pass** (only the existing `listen … http2` deprecation warnings) |

## Measurement (Lighthouse) — not done, and why

Lighthouse BEFORE/AFTER was **not measured**. Running the storefront locally needs the whole stack (admin API + database + storefront).

On this machine, the pnpm store is on another drive (`G:\.pnpm-store`), so there are no hardlinks. Two more agents were installing at the same time.

- The storefront/rpc subset took ~50 min to link.
- The full workspace install had resolved only 357 packages after ~45 min, so it was stopped.

The production server was off-limits for this task, so the public site was not measured either.

What *was* verified instead:

- the cache rules, purge and 304 behaviour (unit tests);
- the inline scripts parse (tests);
- the nginx config is valid in real nginx.

**To measure on the server after deploy** (home, a collection, a product; mobile preset = Moto G Power, 4G/slow-4G throttling, 412 px — also check 360/390 px manually):

```sh
# cold vs cached TTFB and cache status (run twice; 2nd should be HIT)
curl -s -o /dev/null -w '%{http_code} ttfb=%{time_starttransfer}s\n' -D - https://<shop-host>/ | grep -iE 'x-cache|cache-control|age'
# Lighthouse (any machine with Chrome)
npx lighthouse https://<shop-host>/ --form-factor=mobile --throttling-method=simulate --only-categories=performance,seo --output=json --output-path=home.json
# never cached: must show no-store / private and no X-Cache-Status HIT
curl -sI 'https://<shop-host>/?shopnex_preview=x' | grep -iE 'cache-control|x-robots'
curl -sI https://<shop-host>/cart | grep -i cache-control
# purge is not public
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<shop-host>/shopnex/cache/purge   # expect 404
```

Then edit a product in the admin and reload its page: the change must show at once from the storefront cache, and within 10 s through nginx.

## Server-side verification checklist (needs the deploy)

1. `softosites-install-base.sh` / `softosites-domain-add.sh` write `/etc/nginx/softosites-storefront-cache.inc` and `conf.d/softosites-00-cache.conf`, and create `/var/cache/nginx/softosites`. It must be writable by the nginx user.
2. `nginx -t && systemctl reload nginx`. `X-Cache-Status` shows MISS → HIT on a theme page and is absent or BYPASS on cart/account/preview.
3. A suspended shop shows its closed page at once after suspend: purge plus `no-store` on the 403.
4. The background refresh: with `STOREFRONT_CACHE_FRESH_S=5`, a request after 5 s returns `x-cache: STALE`, and the next one returns `HIT` with new content. The refresh renders after the response has been sent; this is the one runtime behaviour not exercised end-to-end here.
5. The purge reaches the storefront from the admin process: look for `storefront purge` warnings in the admin log. There should be none.
6. Lighthouse numbers as above, recorded back into this file.

## Notes

- `pnpm-lock.yaml` is out of date for `modules/softochain/package.json` on `softochain`, so a frozen install fails. Not changed here.
- Incident earlier in this task: another thread's mirror cleanup followed pnpm junctions and deleted files from the main checkout. It was restored from git. Use `git worktree remove`, never a mirror/robocopy delete, on worktrees with `node_modules`.
