# S1 — ShopNex base test (local, TENANCY_MODE=multi)

Run 2026-12-17 on Windows 11, Node 24.14.0 (repo wants 24.22.0; pnpm only warns, nothing was blocked), pnpm 10.7.1 /
`pnpm@latest` via npx. Nothing here touches the live server or upstream.

## Setup that worked

| Step | Result |
|---|---|
| `npm_config_manage_package_manager_versions=false npx -y pnpm@latest install --frozen-lockfile --fetch-timeout 600000` | OK. Old pnpm failed with `ERR_PNPM_BROKEN_LOCKFILE`; the long fetch timeout fixed the next 16.4.5 tarball timeout. It ends with `ERR_PNPM_IGNORED_BUILDS` (esbuild, @parcel/watcher postinstall); esbuild still runs (`esbuild --version` = 0.28.2), so ignored. |
| Database | **Embedded PGlite** (`DATABASE_URL=pglite:K:/SoftoSites/.data/pg`). Podman machine would not start (`win-sshproxy.exe failed to start`, `machine is not listening on ssh port`) and Docker has no daemon, so Postgres was not used. The app migrates the embedded DB on boot. `drizzle-kit migrate` (`pnpm db:migrate`) cannot reach PGlite (hangs), so it is not needed. |
| `.env` (gitignored) | `TENANCY_MODE=multi`, `ROOT_DOMAIN=localhost:4321`, `OPEN_SIGNUP=true`, placeholder secrets |
| Admin + API | `vite dev --port 3000` in `apps/admin-ui` (first start ~3.5 min on this disk, then fast) |
| Storefront | `astro dev --port 4321` in `templates/storefront`. Shops answer at `http://<slug>.localhost:4321` (`*.localhost` resolves to loopback with no hosts-file edit) |

Windows-only upstream bug fixed (logged in PATCHES.md): `templates/storefront/scripts/themes.mjs` spawned
`node_modules/.bin/tailwindcss` without `.cmd`/shell (`spawn ... ENOENT`). `scripts/dev.mjs` and
`templates/storefront/scripts/dev.mjs` have the same pattern for `pnpm`/`astro`; they were not patched: start the two
dev servers directly as above.

## Existing unit tests (tenancy module, embedded DB)

```
cd modules/tenancy && npx tsx --test "tests/**/*.test.ts"
ℹ tests 71   ℹ pass 70   ℹ fail 1
```
The one failure is `tests\module.test.ts: tables lists every table the schema files export` with
`ERR_UNSUPPORTED_ESM_URL_SCHEME ... protocol 'k:'`: a Windows absolute-path bug in the upstream test, not in the code
under test. Not fixed (would be an upstream-file change for no product value).

## The proof: `node scripts/softochain/s1-smoke.mjs`

HTTP only, against the running app: real sign-up, real admin API, real storefront API. Output of the last run:

```
S1 smoke against http://localhost:3000, root domain localhost:4321, run 85edef

PASS  two owners sign up and each gets its own shop  -> shop-c64aa687.localhost:4321 and shop-ce49ffa9.localhost:4321
PASS  each subdomain resolves to its own shop on the storefront  -> alpha host -> alpha shop, beta host -> beta shop
PASS  an unknown subdomain and the bare root resolve to no shop  -> unknown 404, root 404
PASS  BDT currency and Bangla language are set per shop and exposed on the storefront  -> alpha: currencyCode=BDT languageCode=bn; beta: BDT/bn
PASS  catalog isolation: each storefront lists only its own product  -> alpha=["Alpha Panjabi"] beta=["Beta Saree"]
PASS  cash on delivery order: cart -> complete on the alpha shop  -> order #1001 (e0ee85bf-afba-4271-8bef-a02778501f12), paymentUrl=null
PASS  the order is in alpha admin, in BDT, unpaid (COD), and is not visible to beta  -> alpha 1 order (currency BDT, financial pending), beta 0
PASS  beta cannot read alpha resources by id (admin session and storefront)  -> admin product 404, admin order 404, storefront product 404
PASS  beta cannot place alpha product in its own cart  -> status 404, lines 0

all checks passed
```

## Rendered storefront (Astro, real subdomains)

```
curl http://shop-4e6132bc.localhost:4321/            -> 200  <html lang="bn">  <title>S1 alpha 9b7afd
curl http://shop-a8d85793.localhost:4321/            -> 200  <title>S1 beta 9b7afd
curl http://nobody.localhost:4321/                   -> 404  <title>Store not found
curl .../products/alpha-panjabi                      -> 200  data-price>৫০০.০০৳</span>
```

## Findings

1. **No Bangla locale in any storefront theme.** `templates/storefront/themes/*/locales/` has only `en.default`, `de`,
   `es`, `fr`. A shop set to `bn` gets `<html lang="bn">` and Bangla digits for prices, but every UI string
   ("Add to cart", "Your cart is empty") stays English. Needs a `bn.json` per theme: PLAN item A7 (not S2).
2. **Price format** is Intl `bn-BD`: `৫০০.০০৳` (Bangla digits, symbol after). Check with the owner whether he wants `৳৫০০`
   or Latin digits; it is a theme/formatter choice, not a platform limit.
3. A fresh shop is created with `currency=USD, language=en`; our provisioning API (A5) must set BDT/bn.
4. Prices are minor units: `priceCents: 50000` = ৳500.00.
5. Custom domain on local DNS and the dashboard sign-up UI were not exercised here (custom domains are covered by the
   existing `modules/tenancy` domain tests that pass; A6 below adds the TLS gate).
6. Postgres (vs PGlite) is not proven locally; the existing e2e suite (`pnpm e2e`) needs Postgres plus direct DB access
   and so was not run. PGlite and Postgres share one migration set.
