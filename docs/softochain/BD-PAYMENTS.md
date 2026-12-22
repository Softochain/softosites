# Bangladesh payments (WS-2)

bKash, Nagad, SSLCommerz and aamarPay as ShopNex payments apps, plus partial-COD advance and COD risk controls.
Branch `feat/ws2-bdpay`. Researched 2026-12-23.

## Architecture

```
checkout (modules/cart) ─┐                            ┌─ apps/bkash      :5510
landing-page order form ─┼─ modules/payments ──signed─┼─ apps/nagad      :5520
WhatsApp / manual order ─┘   paymentStep, sessions,   ├─ apps/sslcommerz :5530
                             cod rules, reconcile      └─ apps/aamarpay   :5540
                                                              │ all built on packages/bd-payments
```

- Each gateway is a bundled app (`modules/apps/src/apps.ts`: `app_bkash`, `app_nagad`, `app_sslcommerz`,
  `app_aamarpay`; scopes `read_orders`, `write_payment_sessions`), installed per shop like `apps/stripe`.
- `packages/bd-payments` is the shared runtime: the `GatewayAdapter` interface (`create`, `confirm`, `refund`,
  `test`), settings page, signed callback/IPN routes, the per-shop credential store and the test helpers
  (`@shopnex/bd-payments/testing`). Each app is only its adapter (`src/gateway.ts`) plus a tiny server.
- Credentials are per shop: secret fields go through `shop.data.setSecret` (sealed by ShopNex), never returned to
  the browser (the settings page shows "saved" only). Sandbox/live is a per-shop switch. The settings page has a
  **Test connection** button that calls the adapter's `test()` with the typed keys before saving.

## Payment flow (all gateways)

1. ShopNex sends a signed `PaymentSessionRequest`; the app verifies the signature (`shopnex.verifyPaymentsRequest`).
2. The adapter creates the payment at the gateway with our reference (derived from the session id) and the
   exact amount/currency, and returns the hosted page URL. The buyer is redirected there.
3. The gateway returns the buyer to `/x/cb/<token>` and (where it has one) posts the IPN to `/x/ipn/<token>`. The
   token is an HMAC-signed session reference, so callbacks for unknown sessions are rejected.
4. **The redirect is never trusted.** Both routes call `adapter.confirm()`, which asks the gateway's server API
   (execute/query/validation/search) for the result, then checks: status paid, reference equals ours, amount and
   currency equal the session's. Any mismatch → not paid (amount tampering is logged and rejected).
5. Paid → `shop.payments.resolve(sessionId, externalId, { cents, currency })`. ShopNex additionally rejects a
   resolve whose amount differs from the session (`AMOUNT_MISMATCH`) and marks paid idempotently: a duplicate IPN
   or callback resolves the same session again and changes nothing.
6. Failed/cancelled → `shop.payments.reject`. Still pending → nothing; reconciliation picks it up.

**Refunds**: a signed `RefundSessionRequest` → `adapter.refund()`; bKash and SSLCommerz support it, Nagad and
aamarPay answer "refund in the gateway's merchant panel" (no public refund API).

**Reconciliation**: apps register `reconcileSessionUrl` via `shop.payments.configure`. The payments worker
(`modules/payments/src/worker.ts` → `sessions.reconcileDue`) sends a signed `ReconcileSessionRequest` for sessions
pending for 10+ minutes (re-checked every 10 minutes); the app runs `confirm()` (a server-side query) and resolves/rejects. This covers
buyers who close the tab and gateways whose IPN never arrives.

## Gateways

### bKash — Tokenized Checkout v2 (verified against public docs)
Docs: https://developer.bka.sh/docs/grant-token · https://developer.bka.sh/docs/create-payment-3 ·
https://developer.bka.sh/docs/execute-payment-4 · https://developer.bka.sh/docs/query-payment ·
https://developer.bka.sh/docs/search-transaction · https://developer.bka.sh/docs/refund ·
https://developer.bka.sh/docs/refund-status · https://developer.bka.sh/docs/error-codes ·
https://developer.bka.sh/docs/tokenized-without-agreement

- Sandbox base `https://tokenized.sandbox.bka.sh/v2/tokenized-checkout`. **Live base URL is issued at merchant
  onboarding** → it is a settings field (unverified default).
- Grant token (username/password headers + app key/secret) is cached per shop and refreshed with the refresh
  token; bKash limits grant calls (2/hour), so the settings save keeps the token the test just obtained.
- Create (`mode 0011`, without agreement) → `bkashURL`; callback `status=success` → **execute**, falling back to
  **query** if execute errors/times out (already executed). Paid = `transactionStatus Completed`, `merchantInvoiceNumber`
  = ours, amount/currency match. Refund with `paymentID`+`trxID`, idempotent by our refund id.

### SSLCommerz — v4 (verified against archived official docs + official SDK)
Docs: https://developer.sslcommerz.com/doc/v4/ (archived copy used:
https://web.archive.org/web/20261125110506/https://developer.sslcommerz.com/doc/v4/) ·
SDK: https://github.com/sslcommerz/SSLCommerz-PHP

- Sandbox `https://sandbox.sslcommerz.com`, live `https://securepay.sslcommerz.com`.
- Session `/gwprocess/v4/api.php` (`tran_id` = ours, success/fail/cancel → callback, `ipn_url` → IPN; BDT 10–500000).
- Confirm: a posted `val_id` is used only if `tran_id` matches and `verify_sign` checks out (algorithm from the
  official PHP SDK, not the docs page → **verify_sign is SDK-derived**), then always the validation API
  `/validator/api/validationserverAPI.php` (`VALID`/`VALIDATED`, `tran_id`, `currency_amount`/`currency_type`).
  Without a usable `val_id` it queries by `tran_id` (`/validator/api/merchantTransIDvalidationAPI.php`).
- Refund via the same merchantTransID API with `bank_tran_id`, `refund_amount`, `refund_trans_id` (mandatory since
  2025-02-24; we send our refund id without dashes). **SSLCommerz requires the server IP to be whitelisted for refunds.**

### aamarPay (verified against public docs)
Docs: https://aamarpay.readme.io/reference/initiate-payment-json ·
https://aamarpay.readme.io/reference/search-transaction · https://aamarpay.readme.io/reference/sandbox-credentials-1 ·
https://aamarpay.readme.io/reference/instant-payment-notification

- Sandbox `https://sandbox.aamarpay.com`, live `https://secure.aamarpay.com`. Create `/jsonpost.php` → `payment_url`.
- Confirm always calls search `/api/v1/trxcheck/request.php` (`status_code "2"`/`Successful`, `mer_txnid` = ours,
  `amount_original`/`currency_merchant`). Code 7 / failed → rejected. No refund API.

### Nagad — **UNVERIFIED**
No public official API documentation exists (Nagad gives the merchant PDF at onboarding). The adapter follows the
widely used community integration https://github.com/codeboxrcodehub/nagad and is marked `unverified` in code and
in the settings page.

- Sandbox `http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs`, live `https://api.mynagad.com/api/dfs`
  (base URL overridable in settings).
- `check-out/initialize/{merchantId}/{orderId}` (sensitive data RSA-encrypted with Nagad's public key, signed
  with the merchant private key; Nagad's response signature verified) → `check-out/complete/{paymentReferenceId}`
  → `callBackUrl`; confirm by `verify/payment/{paymentRefId}` (status `Success`, orderId, amount).
- Must be checked against the merchant PDF and the sandbox before going live. No refund API.

## Partial-COD advance and COD risk (modules/payments)

Per-shop policy (`cod_policies`, migration `0068_bd_payments.sql`), admin API:
- `GET /admin/cod-policy`, `PUT /admin/cod-policy` — `codMethodIds`, `advanceMethodId`, `advanceMode`
  (`none` | `delivery_charge` | `percent` | `fixed`), `advancePercent`, `advanceFixedCents`, `maxCodCents`,
  `requireAdvanceFirstOrder`, `requireAdvanceAboveCents`, `blockedPhones` (normalised to `8801XXXXXXXXX`).
- `GET /admin/orders/{id}/cod-risk` — the decision recorded on the order: flags (`blocked_phone`, `max_cod_exceeded`,
  `first_order`, `high_value`…), advance required and its amount.

Rules (`cod.ts` → `assessCod`): blocked phone or total above `maxCodCents` → COD refused (`COD_NOT_ALLOWED`, the
order transaction rolls back). Advance = delivery charge, X% (rounded up to the next poisha) or fixed, capped at the
order total; first order / high-value forces an advance even with mode `none` (then the delivery charge, or a
fallback percent when shipping is free). The advance is paid through a payments app; the order becomes
`partially_paid` and the rest is collected on delivery.

## Reusable payment step (for landing pages and other order forms)

`modules/payments/src/payment-step.ts`, exported as `paymentStep`:

1. `paymentStep.prepare(tx, { shopId, order, method })` — inside the transaction that creates the order. Applies
   the COD rules and records flags, or throws `COD_NOT_ALLOWED`.
2. `paymentStep.begin(shopId, orderId, { returnUrl, paymentMethodId }, conn)` — after commit. Starts the advance or
   the full online payment; returns `{ paymentUrl, paymentError, advanceCents }`. Redirect to `paymentUrl` if set.

**Checkout hook (WS-4 coordination):** the only change in `modules/cart` is in `checkout.ts`: `placeOrder` calls
`paymentStep.prepare` in its transaction and `complete()` calls `paymentStep.begin`. Nothing else in the cart changed.

## Running

Env (`.env.example`, `modules/api/src/env-vars.ts`): `BKASH_APP_URL`, `NAGAD_APP_URL`, `SSLCOMMERZ_APP_URL`,
`AAMARPAY_APP_URL` — public URL of each app (callbacks must be reachable by the gateway). Dev:
`docker compose -f deploy/docker-compose.dev.yml --profile bdpay up`.

## Tests

Mocked gateway HTTP only, no real transactions: `packages/bd-payments/tests/core.test.ts` (signatures, tokens,
settings, test-connection) and one suite per app (create, callback/IPN verified server-side, amount/currency
tampering rejected, duplicate IPN idempotent, refund, reconciliation); `modules/payments/tests/cod.test.ts`
(advance maths, risk rules, payment step).

## Limitations / not done

- Nagad entirely unverified; bKash live URL comes from onboarding; SSLCommerz `verify_sign` from the SDK.
- A refund answered `pending` by the gateway is not re-polled yet.
- Production `deploy/docker-compose.yml`/Dokploy and `Caddyfile.apps` not updated (dev compose only).
- SSLCommerz reuses `tran_id` if a failed session is recreated with the same id.
- `pnpm-lock.yaml` importers were added by hand (pnpm 10.7.1 here rewrote the lockfile); run `pnpm install` once.
- Sandbox runs with real merchant sandbox keys still to do.
