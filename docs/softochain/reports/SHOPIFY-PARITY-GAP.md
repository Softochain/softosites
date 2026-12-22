# SoftoSites vs Shopify: parity gap audit (read-only)

Date: 2026-12-22. Branch `softochain`, HEAD `fc1cf3fe`. Target market: Bangladeshi merchants (BDT, COD, mobile wallets, couriers).
Method: `git grep` and file reads on tracked source (modules/*, apps/*, templates/storefront, deploy/). No code was run, so every row is **observed in code** or marked *(inferred)*. A "no hits" result means a case-insensitive search of `modules`, `apps`, `packages`, `templates`, `deploy` found nothing; it is evidence of absence in this tree, not proof the feature cannot be added by an app.

Legend: **Status** = Present / Partial / Missing. **BD** = importance for Bangladesh merchants (H/M/L). **Effort** = S (days) / M (1-2 weeks) / L (multi-week).

Parallel work in progress (excluded from gaps, not audited): landing pages, pixels/CAPI/SEO settings, visitor tracking, customer emails, performance/SPA. Where this report touches customer emails, it lists only what the base notification set lacks, so the owner of that work can reconcile.

## 0. Verdict

SoftoSites (ShopNex v0.19.0 base) is a solid, tested single-currency catalog + checkout + admin with Liquid themes, Shopify/Woo import, webhooks, automations, multi-tenant provisioning and backups. It is **not yet Shopify-class for Bangladesh**. The blockers are not generic ecommerce features; they are BD-specific: **no courier integration, no BD payment gateway at checkout, no zone-based shipping, email-only customer identity, no SMS/WhatsApp, and an order lifecycle that stops at whole-order fulfil/cancel/amount refund.**

## 1. Area-by-area

### 1.1 Products

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Variants with options | Present | `catalog.schema.ts`: `product_options`, `product_option_values`, `variant_option_values`, `product_variants` | H | - |
| SKU (unique per shop) | Present | `product_variants_shop_sku_idx` | M | - |
| Barcode / weight / dimensions | Missing | no `barcode`/`weight` column in `catalog.schema.ts`; no weight use in `modules/cart` | M (weight: H once weight-based shipping exists) | S |
| Compare-at price | Present | `compareAtPriceCents` | H | - |
| Inventory count per variant | Partial | single `inventoryQuantity`, null = untracked (`cart.ts:135,198` blocks over-selling) | H | - |
| Backorder / continue-selling policy | Missing | no hits for `inventoryPolicy`/`backorder` | M | S |
| Multi-location inventory, transfers | Missing | no location table in any schema | L (BD single warehouse is common) | L |
| Low-stock alert | Missing in core | hit only in `packages/mcp/src/tools.ts` (tool, not an alert) | H | S |
| Bulk import/export CSV | Present (products, customers, discounts); orders export only | `apps/admin-ui/src/lib/csv.ts`, `screens/products/import-products.tsx`, `export-products.tsx`, `customers/import-customers.tsx`, `orders/export-orders.tsx` | H | - |
| Bulk edit (price, status, tags) in list | Missing | list only has `bulkDelete` (`product-list.tsx:149`) | M | M |
| Collections manual | Present | `collections`, `product_collections` | H | - |
| Collections automatic (rules) | Missing | no rule columns in `collections` | M | M |
| Tags, product type, vendor | Present | `products.tags`, `productType`, `vendor` | M | - |
| Metafields | Present as custom fields | `modules/custom-fields`, `customFields` jsonb on products/orders/customers | M | - |
| Gift cards | Present | `modules/gift-cards` | L | - |
| Shopify / Woo store import | Present | `modules/store-import/src/shopify.ts`, `woo.ts` | H | - |
| Product reviews | Present as app | `apps/reviews` (JSON-LD in `widget.js`) | M | - |
| Digital products, subscriptions | Missing *(inferred, no hits)* | - | L | L |

### 1.2 Orders

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Manual order from admin | Present | route `admin/orders/new.tsx`, `orders.create` | H | - |
| Draft orders (saved, invoice link, convert) | Missing | `modules/drafts` is theme/page staging (`entity_drafts`), not orders | M | M |
| Edit order (add/remove items, change address) | Missing | no edit function in `orders.ts` exports | H | L |
| Fulfil whole order | Present | `orders.fulfill` | H | - |
| Partial fulfilment / multiple shipments | Missing | comment in `orders.ts:539` "Ships every item (partial fulfillment comes later)"; `FULFILLMENT_STATUSES` has `partially_fulfilled` but nothing sets it *(observed constant, no setter found)* | H | M |
| Cancel + restock | Partial | `orders.cancel`; fulfilled orders cannot be cancelled (`orders.ts:571` comment) | H | M |
| Refund | Partial | `orders.refund` takes an amount only; "stock and fulfilment are not touched" | H | M |
| Returns / RMA / restock on return | Missing | no hits for `rma`/`return_request`; cancel comment "returns come later" | H (BD returns/exchange are common) | L |
| Invoice | Partial | `orders/$id_.invoice.tsx`, `[id]/invoice.tsx`, uses browser `window.print()` (no server PDF, no sequential tax invoice number *(inferred)*) | H | S-M |
| Packing slip / shipping label PDF | Missing | no hits | H | S |
| Order notes | Present | `orders.note` | M | - |
| Order tags | Missing | no `tags` on orders; no hits in `modules/orders`, `screens/orders` | M | S |
| Fraud / risk flags, COD fake-order checks | Missing | "fraud" is only a cancel reason (`CANCEL_REASONS`); no risk fields | H (COD fake orders) | M |
| Order timeline / history | Missing *(inferred)* | no events table; webhook events only | M | M |
| Order list filters, export | Partial | export present; filter depth not audited | M | - |

### 1.3 Customers and accounts

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Customer record | Partial | `customers`: email, name, phone, customFields only | H | - |
| Address book | Missing | no address column/table; storefront routes only `account/index`, `login`, `orders/[id]` | H | M |
| Tags, notes, marketing consent | Missing | none in schema | M | S |
| Segments | Missing | no hits (`segment` is only menu code) | M | M |
| Account creation (register) | Missing as a flow | accounts are created implicitly: login code verifies the mailbox and links guest orders (`accounts.ts` header); no register page, no welcome email | H | M |
| Password login and password reset | Missing by design | customers sign in with a **6-digit emailed code** (`accounts.ts`, `customer_login_codes`); no password fields in `customers.schema.ts` | M (OTP is fine, but must work by phone) | M |
| Phone identity / SMS OTP | Missing | login keyed by email; checkout input requires `email: string` (`checkout.ts:24`) | **H** (many BD buyers have no email) | M |
| Guest checkout | Present | `findOrCreateByEmail` | H | - |
| Privacy export/erase | Present | `modules/privacy` | L | - |
| Unsubscribe / suppression | Present | `email_suppressions`, `unsubscribe/$token` | M | - |

### 1.4 Discounts

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Code: percent / fixed / free shipping | Present | `DISCOUNT_TYPES` in `pricing.schema.ts` | H | - |
| Min subtotal, usage limit, once per customer, start/end | Present | same file | H | - |
| Scope to products/collections/customer groups | Missing | no scope columns | H | M |
| Automatic discounts (no code) | Missing | no `automatic` column | H | M |
| BOGO / buy X get Y / tiered | Missing | no hits | M | M |
| Combine rules | Missing | no hits | L | S |
| First-order / prepaid-only discount (pushes mobile-wallet over COD) | Missing | - | H | S |
| CSV import/export of discounts | Present | `screens/discounts/*` | L | - |

### 1.5 Shipping and couriers

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Flat rate with free-above threshold | Present | `shipping_rates` (`name`, `priceCents`, `freeAboveCents`) | H | - |
| Shipping zones (Dhaka vs outside, by district), weight/price tiers | Missing | `shipping_rates` has no country/region/weight columns | **H** | M |
| BD address model (division/district/upazila) | Missing | address has `province`, `countryCode` only (`checkout.ts:49-66`) | H | S-M |
| Pathao, Steadfast, RedX, Paperfly, eCourier | **Missing** | zero hits for any courier name in modules/apps/packages/templates | **H** | L (S-M each after a shared framework) |
| Carrier-service app interface (rates at checkout) | Present | `carrier_services`, `modules/cart/src/carrier-services.ts`; `apps/shippo` is an example | M | - |
| Tracking number on fulfilment | Present | `fulfillments.trackingCompany/Number/Url` | H | - |
| Courier booking, label, COD amount, status webhook back into order | Missing | needs the above | **H** | L |
| Local pickup point | Present | `order_shipping_lines.pickupPoint` | L | - |

### 1.6 Payments

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Manual methods (COD, bank, any text) | Present | `payment_methods` provider `manual`, staff mark paid | H | - |
| Payment-app interface | Present | `modules/payments/src/methods.ts`, `sessions.ts`, `worker.ts` | H | - |
| Stripe, PayPal apps | Present | `apps/stripe`, `apps/paypal` | L for BD | - |
| bKash / Nagad / Rocket / Upay / SSLCommerz / aamarPay at storefront checkout | **Missing** | no hits in modules/apps/templates; PiPra exists only for SoftoChain's own billing in `integrations/fossbilling` (memory note: PiPra gateways are personal-number wallets) | **H** | L (one app per gateway on the existing app interface) |
| Partial COD / advance (delivery-charge prepaid) | Missing | `amountDue`/`partially_paid` exist for gift cards (`orders.ts:616-646`), but no checkout rule for advance | **H** | M |
| Manual wallet payment capture (customer enters trxID, staff verify) | Missing *(inferred, no hits)* | - | H (common for bKash personal) | M |
| Refund via gateway | Partial | pending refund session sent to payments apps (`orders.ts` comment) | M | - |

### 1.7 Taxes / VAT

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Rates by country/province, inclusive/exclusive, tax shipping | Present | `tax_rates`, `shops.taxesIncluded`, `taxShipping` | M | - |
| BD VAT 15% preset, tax invoice with BIN | Missing | no preset; invoice has no BIN field *(inferred)* | M | S |
| Tax by product class / exempt | Missing *(inferred)* | `tax_rates` has no product scope | L | M |

### 1.8 Online store

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Themes (Liquid, sections, theme editor, code editor) | Present | 5 themes in `templates/storefront/themes`, `screens/online-store/themes/*` | H | - |
| Pages, navigation menus | Present | `modules/content` (`pages`, `menus`), admin routes | H | - |
| Blog / articles | **Missing** | no blog tables or routes (storefront pages: index, collections, products, pages, search, account) | H (SEO) | M |
| URL redirects (301) manager | **Missing** | no hits | H (migration from WooCommerce/Shopify) | S |
| Search | Present | `catalog/src/search.ts` (typo tolerant with extension) | H | - |
| Filters / facets / sorting on collections | Missing in core *(inferred; `templates/storefront/src/core` has no facet code, themes not audited)* | - | H | M |
| Sitemap, robots, JSON-LD product + breadcrumb | Present | `pages/sitemap.xml.ts`, `robots.txt.ts`, `core/seo.ts` | H | - |
| Multi-language | Partial | `modules/languages`; theme locales en/de/es/fr only | H | - |
| **Bangla (bn) locale** | **Missing** | no `bn` file in theme `locales/` or `account-locales/` | **H** | S-M |
| BDT currency | Partial (inferred) | `shops.currency` is configurable (default USD); `Intl.NumberFormat` is used; no ৳ or Bangladesh hit anywhere, never tested with BDT | H | S (verify) |
| Multi-currency storefront | Missing | one currency per shop | L | L |
| Cart page / drawer, hosted checkout | Present | hosted checkout `routes/checkout/$token.tsx`; cart module | H | - |
| Reviews | Present (app) | `apps/reviews` | M | - |
| Wishlist, back-in-stock, product recommendations | Missing *(inferred, no hits)* | - | M | M |
| Cookie banner / consent | Present | `consent-script.ts`, `cookie-banner-card.tsx` | M | - |

### 1.9 Marketing

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Discount codes | Present (see 1.4) | | | |
| Abandoned cart email | Partial | `abandoned_cart_settings` (enabled + delay 15 min-7 days), `abandoned-carts.ts`: **one** reminder per cart, email only | H | M |
| Abandoned checkout list in admin, "send recovery link" | Missing | no hits under `screens/orders` or nav | H | S |
| Reminder sequence (2-3 steps, discount code in step 2) | Missing | single step | H | S-M |
| Email campaigns / newsletter | Missing | no campaign model; automations can `send_email` (`steps.ts`: wait, send_email, http_request, set_field) | M | M |
| SMS / WhatsApp marketing and notifications | **Missing** | no hits | **H** | M |
| Social/Facebook/Google catalog feed | Missing *(inferred)* | - | H (FB shops) | S-M |
| Landing pages, pixels/CAPI, SEO settings, visitor tracking | In progress elsewhere | not audited | | |

### 1.10 Notifications (what the platform sends)

Observed set in `email.schema.ts` `NOTIFICATIONS`: `order_confirmation`, `shipping_confirmation`, `order_cancelled`, `staff_order`, `login_code`, `abandoned_cart`, `layout`. Order events emitted: `created`, `paid`, `fulfilled`, `cancelled`, `updated` (`orders.hooks.ts`, `webhooks.schema.ts`).

| Needed email | Status | BD | Effort |
|---|---|---|---|
| Order confirmation, shipped (tracking), cancelled, staff new-order | Present | H | - |
| Abandoned cart | Present (one step) | H | - |
| Login code | Present | H | - |
| **Account created / welcome** | Missing | H | S |
| **Password reset / set password** | Missing (no passwords exist) | M | M with accounts work |
| **Refund issued**, payment received (paid), payment failed/pending-wallet reminder | Missing: no `refund`/`paid` notification kinds | H | S |
| **Order status changes**: partially shipped, out for delivery, delivered, returned | Missing; `order.delivered` event does not exist (`OrderEvent` has 4 values) | H | M (needs courier status webhooks) |
| Draft-order invoice, order edited | Missing | M | S |
| Low-stock / new-customer staff alerts | Missing | M | S |
| Same set by SMS/WhatsApp | Missing | H | M |
| Bangla email templates | Missing | H | S |

### 1.11 Analytics and reports

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Home dashboard: sales, orders, AOV, returning rate, 7/30/90 days with previous-period compare | Present | `orders/analytics.ts`, `screens/home/home-dashboard.tsx`; note in header: partial refunds are not subtracted from sales | H | - |
| Reports: sales by product, collection, channel, customer, discount, payment method, courier | Missing | only `overview` exists | H | M |
| Live view, sessions, conversion | Missing in base ("no visitor tracking yet"); in progress elsewhere | | | |
| Inventory report, COD collection / settlement report | Missing | | H | M |
| Customer cohorts, repeat rate | Partial (returning rate only) | | M | M |

### 1.12 Staff, security, audit

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Staff invite, roles owner/admin/staff | Present | `tenancy/staff.ts`, `shop_invitations` | H | - |
| Granular permissions (orders only, no price edit, etc.) | Missing | roles are three fixed values; scopes exist only for API tokens/apps (`admin-ui/src/lib/scopes.ts`) | M | M |
| Audit log of staff actions | Missing | no hits for `audit_log`; only webhook/automation run logs | M | M |
| 2FA for staff | Missing | no hits for twoFactor/totp | H (live site, many customers) | S-M (Better Auth plugin) |
| API tokens, OAuth apps | Present | `settings/api-tokens`, `oauth/authorize` | L | - |
| Super-admin, impersonate | Present | `modules/tenancy/platform.ts` | - | - |

### 1.13 Platform

| Feature | Status | Evidence | BD | Effort |
|---|---|---|---|---|
| Apps / integrations marketplace | Present | `modules/apps`, `apps/*`, `settings/marketplace` | M | - |
| Webhooks | Present | `modules/webhooks` | M | - |
| Automations (workflow builder) | Present | `modules/automations` | M | - |
| Domains + SSL | Present | `modules/tenancy/domains.ts`, `modules/softochain/tls.ts`, `deploy/nginx/*` | H | - |
| Backups, restore test | Present | `deploy/ops/softosites-backup.sh` (7 daily, 4 weekly, restore-test.sh), `docs/softochain/BACKUP-RESTORE.md`; per-shop merchant export of everything is not present *(inferred)* | H | - |
| Mobile admin | Partial | responsive sidebar (`use-mobile.ts`, `workspace-tabs.tsx`); no PWA manifest or service worker found | H | M |
| Merchant mobile app, push for new order | Missing | no hits | M | L |
| POS | Missing (note only) | | L | L |
| AI product/page writing | Present | `product-detail` ai-generate, `modules/ai` | M | - |

## 2. Top 15 missing high-importance items (ranked)

1. BD courier integration framework + Pathao, Steadfast, RedX, Paperfly (booking, label, COD amount, status back to order).
2. BD payment gateways at storefront checkout (bKash, Nagad, SSLCommerz, aamarPay) on the existing payment-app interface.
3. COD risk controls and partial-COD advance (prepaid delivery charge), fake-order flags, phone verification.
4. Shipping zones by district/area with weight or price tiers, plus a BD address model (district/upazila).
5. Phone-first identity: make email optional at checkout, SMS OTP login.
6. SMS and WhatsApp notifications for order events.
7. Customer account features: register/welcome, address book, password or set-password flow and reset email.
8. Missing order-status emails: payment received, refund, partially shipped, delivered/out for delivery, returned.
9. Abandoned-cart upgrade: 2-3 step sequence, discount code, admin list of abandoned checkouts, SMS channel.
10. Order lifecycle: partial fulfilment, order edit, item-level refund with restock, returns/RMA.
11. Packing slip, shipping label and server-side PDF invoice with BIN/VAT.
12. Discount engine: product/collection scope, automatic discounts, BOGO, prepaid-only discount.
13. 301 redirect manager, blog, and filters/facets on collections (SEO and conversion).
14. Bangla (bn) storefront, account and email locales; verified BDT/৳ formatting.
15. Staff security and control: 2FA, granular permissions, audit log (plus low-stock alerts and basic sales-by-product reports as the next two).

## 3. Prioritized build plan: parallel workstreams

Streams are split by file ownership so they can run at the same time. Shared files that every stream may touch (`apps/admin-ui/src/components/admin/nav.ts`, `routeTree.gen.ts`, `lib/scopes.ts`, `packages/app/src/admin-api.gen.ts`) must be merged one stream at a time, and generated files regenerated after each merge. The existing customer-emails work and landing/pixel/visitor-tracking work overlap WS-A and WS-F respectively; reconcile with those owners first.

| WS | Name | Owns (files) | Delivers (item numbers above) | Effort | Depends on |
|---|---|---|---|---|---|
| WS-1 | BD couriers | new `apps/pathao`, `apps/steadfast`, `apps/redx`, `apps/paperfly` (+ shared `packages/courier-kit`), `modules/orders/src/fulfillment-*` (new file only) | 1, courier status events | L | none (uses the existing app interface; adds `order.delivered`-type events later in WS-3) |
| WS-2 | BD payments | new `apps/bkash`, `apps/nagad`, `apps/sslcommerz`, `modules/payments/*` | 2, partial-COD advance (part of 3) | L | none |
| WS-3 | Orders lifecycle | `modules/orders/src/orders.ts`, `orders.schema.ts`, `admin-ui/src/screens/orders/*`, `routes/admin/orders/*` | 10, 11, order tags, fraud/COD flags (3), delivered/returned events | L | WS-1 for courier status |
| WS-4 | Checkout, shipping, identity | `modules/cart/*` (shipping rates, zones, checkout), `admin-ui/src/screens/checkout/*`, `settings/shipping.tsx`, `modules/customers/*`, `templates/storefront/src/pages/account/*`, `core/account*` | 4, 5, 7 | L | none; WS-5 consumes phone number |
| WS-5 | Messaging | `modules/email/*`, new `modules/sms`, `settings/notifications/*` | 6, 8, 9 | M-L | WS-4 phone field; WS-3 events (can start with existing events) |
| WS-6 | Pricing and catalog | `modules/pricing/*`, `modules/catalog/*`, `screens/discounts/*`, `screens/products/*` | 12, inventory policy, low-stock, barcode/weight, auto collections, bulk edit | M-L | none |
| WS-7 | Online store content and i18n | `modules/content/*` (redirects, blog), `modules/languages/*`, `templates/storefront/**` (not `pages/account`), theme locales | 13, 14 | M | none |
| WS-8 | Platform security and reports | `modules/tenancy/staff.ts`, `modules/auth/*`, new `modules/audit`, `modules/orders/src/analytics.ts` (new report files), `screens/home/*`, `settings/staff.tsx`, PWA manifest in `apps/admin-ui` | 15, reports, mobile PWA | M | none |

Suggested order: start WS-1, WS-2, WS-4 and WS-6 together (they are the BD blockers and touch disjoint modules); WS-3 and WS-5 start once WS-4 defines the phone field and WS-1 defines courier status events; WS-7 and WS-8 run whenever capacity allows.

## 4. What this audit did not verify

- Theme-level features (filters, wishlist, quick view) inside the 5 Liquid themes were not read file by file.
- Admin list filters, order timeline UI and invoice content were checked by name only, not rendered.
- No test was run and nothing was exercised in a browser; BDT rendering is inferred from `Intl.NumberFormat` use.
- Parallel in-flight branches were not read; some "missing" items may already be in progress there.
