# Point of Sale (`apps/pos`)

A bundled ShopNex app: a touch-first counter screen inside the admin (tablet and phone, English and বাংলা).
Shops install and activate it from **Apps**; while it is not installed nothing POS shows. It is plan-gated: the
shop's plan must include the `pos` feature (`modules/softochain/src/plans.ts`, overridable with
`SOFTOCHAIN_PLAN_LIMITS`), and staff need the **Point of sale** permission (owners and admins always have it).

## What it does

- Product search by name/SKU and barcode (keyboard-wedge scanners, or the camera through `BarcodeDetector`), variants
- Cart with line discounts and an order discount; VAT included or added; cash rounding
- Customer lookup by phone or name, or a new customer from a Bangladeshi mobile number
- Split payments: cash (with change), card/manual, bKash Personal (reference), due/credit (named customers only)
- Hold and resume carts; returns and refunds of POS sales
- 80 mm thermal receipts (HTML, print or save as PDF), emailed through the shop's email settings, or sent by SMS
  through the shop's own gateway URL
- Registers and cash sessions: open with a float, X report any time, close with counted cash → Z report (over/short)
- Offline: sales are queued in IndexedDB and replayed when the connection is back. Each sale carries a client key, so a
  replay never sells twice; stock taken offline may go below zero and the order is tagged `pos-stock-conflict`
- Daily POS sales report

## How it fits

A sale is a ShopNex order created through the orders module's POS endpoints (`/admin/pos/*`, `modules/orders/src/pos.ts`):
stock goes through the normal reservation, the order is tagged `channel:pos` and paid with manual tenders. This app keeps
only its own records in the `app_pos` schema (`APP_DATABASE_URL`): registers, sessions with frozen Z reports, a log of
sales and returns per client key, and held carts. Per-shop settings live in the shop's encrypted app storage.

| File | |
| --- | --- |
| `src/server.tsx` | Process entry (port 5800, `POS_APP_URL`, `POS_APP_KEY`) |
| `src/app.tsx` | Routes, plan and permission guard |
| `src/core.ts` | The ShopNex admin API calls |
| `src/store.ts`, `src/schema.ts`, `drizzle/` | The app's tables and the X/Z report maths |
| `src/cart.js` | Cart and payment maths for the browser (kept equal to `modules/orders/src/pos-math.ts` by tests) |
| `src/pos-client.js`, `src/pos.css`, `src/pages.tsx` | The counter screen |
| `src/receipt.tsx`, `src/settings.ts`, `src/i18n.ts` | Receipts, settings, labels |

## Run

```sh
POS_APP_URL=http://localhost:5800 pnpm dev:pos   # also set POS_APP_URL on ShopNex to make it installable
pnpm --filter @shopnex/pos test
pnpm --filter @shopnex/pos typecheck
```
