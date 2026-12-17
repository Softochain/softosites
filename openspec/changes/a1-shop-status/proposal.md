## Why
PLAN item **A1**. A SoftoSites shop is a 24-hour preview, then a paid live site, and can be suspended for non-payment
or expire. ShopNex core has no shop status, so a preview never ends and an unpaid shop keeps selling.

## What changes
- New module `modules/softochain` with table `softochain_shops` (one row per provisioned shop: `status`
  trial|active|suspended|expired|deleted, `plan`, `trial_ends_at`, `kind`, owner reference, order id). No column is added
  to core's `shops` table.
- Lifecycle service: create preview, activate, suspend, unsuspend, terminate, extend preview, expire (sweeper).
- Storefront gate: a shop whose status is not trial/active (or whose trial ended) is refused on the storefront with a
  reason (`shop_suspended`, `shop_expired`, `shop_deleted`) and the template shows a friendly page.

## Core patch? Yes, small (logged in PATCHES.md)
- `modules/tenancy/src/resolve.ts`: a `shop.storefront-gate` hook (kit `defineHook`) is run after the shop is found.
- `modules/storefront/src/storefront.procedures.ts`: maps the refusal to HTTP 403 `{ reason }`.
- `templates/storefront/src/core/theme.ts`: renders the suspended / preview-ended page.
Why not a module: the shop lookup is in core and runs on every storefront request.
