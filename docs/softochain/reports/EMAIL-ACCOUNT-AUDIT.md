# Customer emails and accounts: audit (2026-12-22)

Branch `feat/customer-emails`, from `softochain` at fc1cf3fe. What exists was read from the code; "Gap" items are
what this branch adds. Status at the end of the branch is in the last section.

## What already works (ShopNex base)

| Area | State before this branch |
| --- | --- |
| Outbox | `email_deliveries`: rendered in the order's transaction, sent by `startEmailWorker` (started in `apps/admin-ui/src/server.ts`), `SKIP LOCKED` claims, 6 attempts over ~6 h, `pending / sent / failed / skipped` with `last_error`, 30-day retention. |
| Templates | Liquid (LiquidJS, sandboxed, auto-escaped), per-shop edits in `email_templates`, a shared `layout`, admin editor with preview, "send test" and revert, on/off per notification. |
| Order events | `order.created` / `order.paid` → order confirmation + staff email; `order.fulfilled` → shipping confirmation with tracking; `order.cancelled` → cancellation (only if a confirmation was sent). |
| Abandoned cart | Off by default; **one** reminder after `delay_minutes`; stops when the cart is no longer `active` (checked at queue and at send); signed, non-expiring unsubscribe link; `/unsubscribe/$token` page. Recovery link `/checkout/<cart token>` reopens the same cart. |
| Customer accounts | Passwordless: emailed 6-digit code (10 min, 5 guesses, hashed, single use, rate-limited by email/IP/shop, same answer for every address). Storefront pages `/account`, `/account/login`, `/account/orders/[id]` are theme-independent (all 5 themes). Order history with payment and shipping status. |
| Sending | Per-shop SMTP only (Settings → Email), password encrypted, login verified before saving. **Off = nothing is sent.** |

## Gaps against the brief (Shopify parity)

| # | Gap | Severity |
| --- | --- | --- |
| G1 | No platform default sender: a new shop with no SMTP of its own sends no email at all (order confirmations included). | P0 |
| G2 | No per-shop "from name" / reply-to when using the platform sender; no custom sending domain with SPF/DKIM/DMARC records or a verify button. | P1 |
| G3 | Missing emails: account welcome, email verification, password reset, payment received (manual methods marked paid), delivered, refunded (full and partial). | P1 |
| G4 | No password accounts: register / password sign-in / forgot password do not exist (only the code sign-in). | P1 |
| G5 | Abandoned cart is a single reminder; brief asks for a 1 h / 24 h / 72 h sequence that stops on order. | P1 |
| G6 | Default templates are English only; shops in Bangla get English emails. No brand colour (button colour is fixed). | P1 |
| G7 | No `List-Unsubscribe` header on the marketing (abandoned cart) email; transactional mails correctly have none. | P2 |
| G8 | No per-shop send rate limit on a shared sender (one shop could exhaust the platform quota). | P2 |
| G9 | No "delivered" order state or event (Shopify: shipment status → delivered). | P2 |
| G10 | No SMS hook for order status. | P2 (interface only) |
| G11 | Customer addresses: not stored on the customer (only on orders). | P2 |
| G12 | Bounces: only SMTP-time failures are recorded (provider bounce webhooks are provider-specific). | P3, not in this branch |

## Status at the end of the branch

| # | Status | How |
| --- | --- | --- |
| G1 | Closed | `modules/email/src/sender.ts`: platform sender from `SHOPNEX_SMTP_URL` + `SHOPNEX_MAIL_FROM` (optional `SHOPNEX_SPF_INCLUDE`, `SHOPNEX_DMARC_RUA`, `SHOPNEX_PLATFORM_EMAILS_PER_HOUR`, default 500). A shop's own SMTP still wins when set. Without the env vars behaviour is unchanged (logged only). |
| G2 | Closed | New `email_sender` table and Settings → Email → "Sender" card: From name, Reply-To, brand colour, own domain. The card lists the SPF / DKIM / DMARC records with copy buttons and a Verify button (DNS TXT lookup). Mail goes out as `hello@domain` with a DKIM signature only after the domain verifies; before that it is "Shop name <platform address>" with the shop's Reply-To. Records removed later → unverified again on the next check. |
| G3 | Closed | New notifications `payment_received`, `order_delivered`, `order_refunded`, `customer_welcome`, `customer_verify`, `password_reset`, each editable, previewable, test-sendable and switchable in the existing editor. One refund email per order; a cancelled order gets the cancellation, not a refund email. "Processing" is covered by payment received. |
| G4 | Closed | `modules/customers/src/accounts.ts`: register, verify email, password sign-in (scrypt), forgot / reset, change password. Reset and verify tokens are random, stored only as an HMAC digest, single-use, expiring (reset 1 h, verify 48 h), rate-limited per email/IP/shop. Same reply for every address; registering an existing email sends a reset email instead of saying it exists. Reset ends other sessions. Code sign-in kept. Storefront pages `/account/register`, `/forgot`, `/reset`, `/verify` (POST button, so mail scanners cannot use the link), `/addresses`. |
| G5 | Closed | `abandoned_cart_settings.steps_minutes`, default 60 / 1440 / 4320; admin shows a 3-row sequence editor. Each step has its own subject and is queued once (`email_deliveries.step`). Stops on checkout (queued steps are skipped at send time) and on unsubscribe. Steps more than 24 h late are not sent. |
| G6 | Closed | Every default template in English and Bangla (picked from the shop language), Noto Sans Bengali fallback, shop logo and brand colour in the layout, 600 px fluid layout. Screenshots at 390 px wide: `emails/*-mobile.png`, 0 px horizontal overflow. |
| G7 | Closed | `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` on abandoned cart only; order and account mail have none (tested). |
| G8 | Closed, per process | Hourly per-shop limit on the platform sender; over the limit a message is deferred 10 min without using an attempt. The counter lives in memory, so it is per server process. |
| G9 | Closed | `fulfillments.delivered_at`, `markDelivered` + `POST /admin/orders/{id}/mark-delivered`, `order.delivered` event, "Mark as delivered" button on the order page. |
| G10 | Interface only | `modules/email/src/sms.ts`: `SmsGateway` interface, null gateway by default (off), BD number normalisation (+880), EN/BN texts for shipped / delivered / cancelled. Runs after the email in the background and never throws. No real BD gateway adapter is included. |
| G11 | Closed | `customers.addresses` (JSON, max 10, one default); storefront `/account/addresses`. |
| G12 | Open | Failed / retrying status with the last error is visible in Settings → Notifications; provider bounce webhooks are not wired. |

Migration: `modules/db/migrations/0069_customer_emails.sql` (generated by drizzle-kit after merging `softochain`, which had taken 0066 to 0068; the DDL matched the branch's original 0066 exactly, plus a backfill of `steps_minutes` from the old `delay_minutes`).

### Checks run

- Module tests (node:test, PGlite): email 131/132, customers 66/67, orders 113/114, payments 49/50, storefront 60/60, storefront template account-text 12/12. The single failure in each module is the existing "tables lists every table" test, which fails on Windows drive paths (`ERR_UNSUPPORTED_ESM_URL_SCHEME`) on untouched modules too.
- `modules/email/tests/lifecycle.test.ts` (22 tests) sends through a local fake SMTP server: every order and account email, Bangla, Reply-To, retry, platform sender, domain verify with DKIM, rate limit, the 3-step abandoned sequence and both stop conditions, SMS hook.
- Typecheck: 0 errors in customers, storefront, email, storefront-sdk, admin-ui; `astro check` on the storefront template 0 errors.
- Local e2e: `node ../../node_modules/tsx/dist/cli.mjs scripts/e2e-emails.ts` from `modules/email` produced the 11 messages saved in `emails/` (.eml and decoded .html).

### Not verified here

Real provider delivery and DKIM as seen by a real inbox; real DNS lookups; the admin screens and storefront account pages were typechecked, not clicked through in a browser; the migration ran on PGlite, not a real Postgres; no SMS gateway adapter.
