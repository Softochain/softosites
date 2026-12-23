# Core patches to ShopNex

Every change to upstream ShopNex files (outside new modules, new apps and docs/softochain/) is listed here so
upstream releases stay mergeable. Base: upstream tag v0.19.0.

| Date | Files | PLAN item | Why it could not be an app or module |
|---|---|---|---|
| 2026-12-16 | CLAUDE.md | — | Added the SoftoChain fork section at the top |
| 2026-12-17 | templates/storefront/scripts/themes.mjs | S1 | Windows dev: Tailwind CLI spawn needed `.cmd` + shell (`spawn ... ENOENT`). Guarded by `process.platform === 'win32'`, no effect on Linux |
| 2026-12-17 | modules/tenancy/src/{resolve,index,staff,domains}.ts, new modules/tenancy/src/hooks.ts | A1, A3 | Storefront gate + plan-limit hooks (kit hooks by name; no listener = no effect) |
| 2026-12-17 | modules/catalog/src/products.ts | A3 | One `shop.limit` hook call in product create |
| 2026-12-17 | modules/storefront/src/storefront.procedures.ts | A1 | Suspended/expired/deleted shop answers 403 with reason |
| 2026-12-17 | modules/api/src/app.ts, modules/api/package.json | A4, A5, A6 | Mounts the softochain routes (`/api/softochain`, `/api/sso/fossbilling`, `/api/tls/allowed`) |
| 2026-12-17 | modules/db/migrations/0062_softochain_platform.sql (+meta) | A1-A5 | Additive: 5 new softochain_* tables, no change to core tables |
| 2026-12-17 | templates/storefront/src/core/theme.ts | A1 | `shopClosed` page for a 403 with reason (suspended / preview ended / deleted) |
| 2026-12-17 | deploy/Caddyfile, deploy/start.sh, new deploy/Caddyfile.customdomains | A6 | On-demand TLS `ask` for customers' own domains (config reviewed, not validated: no caddy binary here) |
| 2026-12-17 | scripts/modules-check.mjs | — | Windows path separator fix; docs/architecture.md regenerated |
| 2026-12-17 | deploy/start.sh | A6 | `PROXY=none` skips Caddy and `STOREFRONT_HOST` sets the storefront's bind address, so host nginx can reach both apps (owner chose nginx). Defaults unchanged |
| 2026-12-17 | deploy/Caddyfile, Caddyfile.apps, Caddyfile.customdomains, Caddyfile.shops | A6 | Comment only: marked optional/unused for SoftoChain |
| 2026-12-17 | modules/rpc/src/index.ts | F1 | Route-gate registry (`addRouteGate`/`checkRouteGates`); `admin` and `adminOrToken` call it after resolving the shop. No gate registered = no effect |
| 2026-12-17 | modules/storefront/src/storefront.procedures.ts | F1 | Same gate call in the shop-resolving middleware (ecommerce storefront routes 404 when the feature is off) |
| 2026-12-17 | modules/api/src/router.ts | F1 | Mounts `admin.features` (get / set / setPlatform) from the softochain module |
| 2026-12-17 | modules/db/migrations/0063_softochain_features.sql (+meta) | F1 | Additive: `category`, `features`, `feature_overrides` columns on softochain_shops |
| 2026-12-17 | apps/admin-ui: components/admin/{nav.ts,use-nav-filter.ts}, routes/admin/{route,index}.tsx, routeTree.gen.ts, new lib/features.ts, components/admin/feature-off.tsx, screens/settings/features-card.tsx, screens/home/site-home.tsx, routes/admin/settings/features.tsx | F1 | Hide ecommerce nav when off, show an "ecommerce is off" card on ecommerce paths, site home instead of the shop dashboard, Settings → Features toggle |
| 2026-12-17 | docs/architecture.md | F1 | Regenerated (softochain now depends on rpc) |
| 2026-12-17 | (no core code change) | A6 | Checked: storefront resolves the shop from the custom host already; the admin resolves the shop from the session and stays under `/admin`, so `/site-admin` is an nginx alias, not a core patch |
| 2026-12-22 | modules/rpc/src/index.ts | H4 | Route gates also receive the route's HTTP method, `superAdmin` and `viaToken` (optional third argument of `checkRouteGates`), so the softochain status gate can make a suspended/ended shop read-only and let super admins through. Existing gates and callers unchanged |
| 2026-12-22 | modules/api/src/env-vars.ts | H4 | Documents `SOFTOCHAIN_BILLING_URL` (named in the read-only message) |
| 2026-12-22 | apps/admin-ui: routes/admin/route.tsx, new components/admin/shop-standing.tsx | H4 | Read-only banner while suspended / preview ended, a "site deleted" card instead of pages once the API refuses the shop |
| 2026-12-22 | modules/api/src/app.ts, modules/api/src/router.ts, modules/api/package.json | Landing pages | Mounts the public landing routes (`GET /api/lp/:slug`, `POST /api/lp/:slug/order`) and `admin.landingPages` from the new `modules/landing` |
| 2026-12-22 | modules/db/migrations/0068_landing_pages.sql (+meta) | Landing pages | Additive: `landing_pages`, `landing_orders` tables, no change to core tables |
| 2026-12-22 | modules/email/src/notifications.ts | Landing pages | Buyer emails skip placeholder addresses on the reserved `.invalid` domain (phone-only landing buyers get `p<digits>@phone.invalid`); staff emails unchanged |
| 2026-12-22 | apps/admin-ui: components/admin/nav.ts, routeTree.gen.ts, package.json | Landing pages | "Landing pages" under Online store; new routes/screens live under `online-store/landing-pages` |
| 2026-12-23 | modules/payments/src/{sessions,worker,payments.router,payments.contract,payments.schema,payments.errors,payments.module,methods,index}.ts, new cod.ts, payment-step.ts | WS-2 | COD risk rules, partial-COD advance, reusable payment step, amount cap/`AMOUNT_MISMATCH`, `partially_paid`, reconciliation of pending sessions. Sale gateway now taken from the method's app. See BD-PAYMENTS.md |
| 2026-12-23 | modules/db/migrations/0068_bd_payments.sql (+meta) | WS-2 | Additive: `cod_policies`, `order_risk_assessments`, session reconcile columns |
| 2026-12-23 | packages/marketplace-sdk/src/payments.ts, packages/app/src/index.ts | WS-2 | `ReconcileSessionRequest` + `reconcileSessionUrl` in `payments.configure` (optional; existing apps unaffected) |
| 2026-12-23 | modules/cart/src/checkout.ts | WS-2 | Payment-step hook only: `placeOrder` → `paymentStep.prepare`, `complete()` → `paymentStep.begin` |
| 2026-12-23 | modules/apps/src/apps.ts, modules/api/src/env-vars.ts, .env.example, deploy/docker-compose.dev.yml, pnpm-lock.yaml | WS-2 | Bundles app_bkash/app_nagad/app_sslcommerz/app_aamarpay (dev profile `bdpay`), documents `*_APP_URL` |
| 2026-12-23 | modules/payments/tests/sessions.test.ts | WS-2 | Expectation follows the sale-gateway change (`fakepay` instead of `app`) |
