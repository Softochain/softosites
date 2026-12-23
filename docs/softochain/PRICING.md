# SoftoSites pricing (set 2026-12-23, revised 2026-12-24)

Three plans, BDT, paid by bKash / Nagad / Rocket / Upay through PiPra. Every plan: **0% transaction fee, unlimited
orders**, the AI site builder, ad landing pages, BD couriers (Pathao, Steadfast, RedX) and COD + mobile-wallet checkout.

|                           | **Business Site**            | **Online Store**              | **Store Pro**                   |
| ------------------------- | ---------------------------- | ----------------------------- | ------------------------------- |
| Monthly                   | ৳499                         | ৳999                          | ৳1,499                          |
| 3 months                  | ৳1,349 (save 10%)            | ৳2,699 (save 10%)             | ৳4,049 (save 10%)               |
| Yearly                    | ৳4,788 (= ৳399/mo, save 20%) | ৳9,588 (= ৳799/mo, save 20%)  | ৳14,388 (= ৳1,199/mo, save 20%) |
| Storage                   | **5 GB**                     | 10 GB                         | 15 GB                           |
| Products                  | 500                          | 5,000                         | Unlimited                       |
| Orders / transaction fee  | Unlimited / 0%               | Unlimited / 0%                | Unlimited / 0%                  |
| Staff accounts            | 3                            | 10                            | 25                              |
| Custom domains            | 1                            | 2                             | 5                               |
| Ad landing pages          | 10                           | 50                            | Unlimited                       |
| AI builds / edits per day | 10 / 50                      | 20 / 200                      | 50 / 500                        |
| POS                       | —                            | 1 outlet included             | Unlimited outlets               |
| Support                   | Chat & email                 | Chat & email                  | Priority                        |

Free preview (trial, 24 h): 20 products, 1 staff, no custom domain, 500 MB, 2 landing pages, 5 builds / 20 edits.

**Revision 2026-12-24 (owner decision):** Online Store ৳999/mo · ৳2,699/3 mo · ৳9,588/yr with 10 GB; Store Pro
৳1,499/mo · ৳4,049/3 mo · ৳14,388/yr with 15 GB. Other limits unchanged. The competitor notes below were written for the
earlier ৳1,199 / ৳2,499 prices; the new prices are lower still.

## Why these numbers (competitors read 2026-12-23, USD at 124.975 BDT, Wise mid-market)

| Our plan            | Closest competitor tier                                                                                                                        | Their price      | Why ours is better value                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Business Site ৳499  | Zatiq Starter ৳599 (500 products); BDBONIK Starter ৳450 (500 products, 1 courier, no AI); DeshiCommerce Starter ৳4,800/yr (50 products)        | ৳450–৳599/mo     | Same 500 products as Zatiq for ৳100 less, every courier (BDBONIK: 1), AI builder (neither has it), 5 GB. Yearly ৳4,788 vs DeshiCommerce ৳4,800 with 10× the products.                             |
| Online Store ৳1,199 | BitCommerz SME ৳1,299 (৳999/mo yearly = ৳11,988), 1,000 products, 20 GB, 5 staff, **450 orders/mo cap**, no built-in POS                       | ৳1,299/mo        | ৳100/mo cheaper and ৳1,200/yr cheaper yearly; 5× products, 25 GB vs 20, 10 staff vs 5, unlimited orders vs 450, POS included. Also undercuts Zatiq Pro ৳1,099 on value (5,000 vs 2,000 products). |
| Store Pro ৳2,499    | BitCommerz Startup ৳2,999 (৳2,499/mo yearly), 100 GB, 20 staff, 1,500 orders/mo cap; SeloraX Starter ৳2,999 (3 staff); BDBONIK Advanced ৳2,950 | ৳2,950–৳2,999/mo | ৳500/mo cheaper than BitCommerz Startup with the same 100 GB, more staff (25 vs 20), no order cap, unlimited POS outlets; yearly ৳1,999/mo vs their ৳2,499.                                       |

Global options cost more and lack BD rails: Shopify Basic $25/mo ≈ ৳3,124 (+2% fee on third-party gateways, no
bKash/Nagad or BD couriers natively), Hostinger Website Builder ecommerce (BD page) ৳239–৳1,099 intro, renewing
higher, Stripe/PayPal only.

**POS:** included in Online Store (1 outlet) and Store Pro (unlimited). BitCommerz SME has no built-in POS, so
including it in the mid plan is the clearest single win against the most-shopped tier; one outlet keeps the cost
small and gives multi-outlet shops a reason to move to Pro. The POS app shipped in apps/pos (2026-12-23).

**Ladder vs hosting:** Hosting Starter ৳2,628/yr, Pro ৳4,788/yr, Turbo ৳11,880/yr. Business Site yearly = Hosting
Pro yearly: same price, but the site is built and managed for the customer. Online Store sits just under Turbo.

## Where it lives

- **Billing (FOSSBilling, billing.softochain.com):** products #32 Business Site, #33 Online Store, #34 Store Pro;
  payment rows 31/32/33 set to recurrent with 1 M / 3 M / 12 M prices above; the `sites_features` list in each
  product's config updated. Products stay **disabled and hidden** until checkout passes end to end. Backup of the
  rows before the change: `/root/backups/fossbilling-products-32-34-20261223-153122.sql` on the server.
- **Limits (code):** `modules/softochain/src/plans.ts` (`DEFAULT_LIMITS`), overridable without a deploy by
  `SOFTOCHAIN_PLAN_LIMITS`, e.g. `{"business":{"storageMb":10240}}`.
- **Enforcement:** products, staff, domains (existing), AI per day (existing), **storage** (new: an upload that would
  pass the plan's storage is refused with "Your plan includes 5 GB of storage and … is used … Delete images you no
  longer use, or upgrade the plan"), **landing pages** (new: creating or duplicating a page past the cap is refused).
  **POS outlets** (new): a plan has POS only with at least one outlet (`pos` counts as off while `posOutlets` is 0, also
  after a `SOFTOCHAIN_PLAN_LIMITS` override), so Business Site has no POS, Online Store 1 outlet, Store Pro unlimited.
  The limit is published in the usage API (`pos_outlets`) and in the admin's `GET /admin/features`
  (`entitlements.posOutlets`); the POS app (`apps/pos`) counts its active registers against it and refuses a new one,
  or switching one back on, past the limit with 422 `LIMIT_REACHED` ("Your plan allows 1 POS outlet (registers) …").
  Registers a shop already has after a downgrade keep working; it just cannot add more.

## Sources (accessed 2026-12-23)

bitcommerz.com/en/pricing · selorax.io/pricing · zatiqeasy.com/pricing · deshicommerce.com/pricing ·
bdbonik.com/pricing · shopzero-bd.pages.dev · shopify.com/bd/pricing · hostinger.com/bd/ecommerce · wix.com/plans
(Wix figures unverified: regionalised page) · wise.com USD→BDT.
Not verified (no public pricing found): Shoparu, Storex, Funnel Liner, Dokani, Ecomtech BD.
