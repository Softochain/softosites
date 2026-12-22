# WS-6 Pricing and catalog (status: backend done, admin UI not started)

Branch `feat/ws6-catalog`, migrations 0070 (discounts) and 0071 (catalog). Renumber on merge if parallel branches took the same numbers.

## Done
- Discounts: product/collection scope, automatic discounts, buy X get Y, minimum subtotal/quantity, per-customer and total limits, schedule, combinability (`combinesWith*`), free shipping by country. Pure engine in `modules/pricing/src/discount-engine.ts`; `showcasePrice` helper for product display.
- Catalog: rule-based automatic collections, inventory policy (deny/continue), low-stock threshold and list (`GET /admin/inventory/low-stock`), bulk editor API (`PATCH /admin/products/bulk`, all or nothing), Shopify CSV export/import (`GET /admin/products/export`, `POST /admin/products/import`), facets with options and availability (admin and storefront SDK).
- Rule prices are typed in shop currency (30 = 30.00); CSV money uses two decimals.

## Touches outside pricing/catalog
- `modules/cart/src/cart.ts`, `checkout.ts`: discount calculation through the pricing engine, plus stock check honours policy `continue`. `CartView` gained `discounts` / `appliedDiscounts`.
- `modules/orders/src/orders.ts`, `discount-redemptions.ts`: resolve and redeem via the engine (likely conflict with WS-3).
- `packages/storefront-sdk/src/contract.ts`: facets gained `options`, `availability`.
- admin-ui discount import/export: defaults for new fields; export lists code discounts of basic types only.

## Not done
- Admin UI: spreadsheet bulk editor, Shopify CSV dialogs, low-stock list, discount form fields, collection rules editor, metafields check.
- Storefront product response does not yet show `showcasePrice`; cart shows `appliedDiscounts` only via cart module.
- Route order of `/admin/products/export|import|bulk` vs `/admin/products/{id}` unverified over HTTP.

## Tests (embedded DB)
pricing 68/69, orders 116/117, cart 117/120, catalog 123/123, storefront catalog 22/22. Failures are pre-existing on the base checkout: `module.test` "tables lists every table" (Windows file URL), abandoned-cart reminder, and the cart "carrier service" test in the full run.
