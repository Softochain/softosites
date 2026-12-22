# Order lifecycle events (WS-3)

How an order moves after checkout, which events fire, and how couriers (WS-1), the risk checker (WS-2) and customer
emails plug in. Code: `modules/orders/src/orders.ts`, `order-ops.ts`, `drafts.ts`.

## Events

Every change fires up to three things. Each one runs inside the same transaction as the change:

- an `orderEvent` hook (`@shopnex/orders`, `orderEvent.run`). The customer-emails module listens to it.
- a webhook topic (`emit`, delivered to the shop's webhook endpoints and apps).
- a row in `order_events`, the timeline shown on the admin order page.

| Change | `orderEvent` | Webhook topic | Timeline kind |
| --- | --- | --- | --- |
| Order placed | `order.created` | `order.created` | — |
| Marked as paid | `order.paid` | `order.paid` | `paid` |
| Some items shipped | `order.partially_fulfilled` | `order.partially_fulfilled` | `fulfilled` |
| Last items shipped | `order.fulfilled` | `order.fulfilled` | `fulfilled` |
| Shipment delivered | `order.delivered` | `order.delivered` | `delivered` |
| Shipment came back (RTO) | `order.returned` | `order.returned` | `returned` |
| Return received at the shop | `order.returned` | `order.returned` | `return` |
| Money refunded (settled, > 0) | `order.refunded` | `order.refunded` (any refund, incl. item-only) | `refunded` |
| Cancelled | `order.cancelled` | `order.cancelled` | `cancelled` |
| Edited (items, qty, shipping) | — | `order.updated` | `edited` |
| Tags, notes, risk | — | `order.updated` (tags, risk) | `tags` / `note` / `risk` |
| Stock fell to or below the threshold | `inventory.low` hook | `inventory.low_stock` | — |

`order.delivered` is the same event the customer-emails thread added. WS-3 did not add a second one.
`order.partially_fulfilled` sends the shipping-confirmation email. `order.returned` sends no email.

The low-stock threshold is `metadata.lowStockThreshold` on the shop and defaults to 5. The alert fires once, at the
moment stock crosses the threshold, and not again on every order after that.

## Couriers (WS-1): delivered and returned

Courier integrations call the admin API with an API token or app token that has the `write_orders` scope:

```
POST /api/v1/admin/orders/{id}/mark-delivered   { "fulfillmentId"?: uuid }
POST /api/v1/admin/orders/{id}/mark-returned    { "fulfillmentId"?: uuid, "restock"?: true, "reason"?: string }
```

- If `fulfillmentId` is left out, the order's latest shipment is used. Pass it when an order has more than one
  shipment (partial fulfilment).
- `mark-delivered` can be repeated safely. It refuses a shipment that was already returned.
- `mark-returned` is for a parcel that was never delivered (return to origin). It undoes the shipment:
  - the items count as unshipped again
  - stock comes back unless `restock: false`
  - the order goes back to unfulfilled or partially fulfilled
  - it refuses a delivered shipment; a parcel the customer sends back after delivery goes through a return instead (below)

## Partial fulfilment

`POST /admin/orders/{id}/fulfill` takes `lines: [{ orderItemId, quantity }]` along with the tracking details. If
`lines` is left out, everything still unshipped goes in one shipment. Each shipment stores its lines.

The fulfilment status moves `unfulfilled` → `partially_fulfilled` → `fulfilled`.

## Cancel and refunds

- **Cancel** works only while nothing has shipped. After that, refund the unshipped items or create a return.
- **Refund** (`POST /admin/orders/{id}/refund`, payments module):
  - `amountCents`, `lines: [{ orderItemId, quantity, restock }]` and `note` are all optional, but at least one of an
    amount or lines is needed.
  - With `lines` and no amount, the refund is worth those items: net of discounts, plus tax when prices exclude tax,
    capped at what is left to refund.
  - `amountCents: 0` with `lines` takes the items off the order without giving money back.
  - Unshipped units are cancelled first.
- Refunds through a payments app stay pending until the app confirms. Manual and COD refunds settle at once.

## Returns

```
requested → approved → received → refunded | exchanged
          ↘ rejected (from requested or approved)
```

- **Request**: `POST /admin/orders/{id}/returns { lines, reason?, note? }`. Only units that were shipped, not refunded
  and not already in an open return can be returned.
- **Receive**: `POST …/returns/{returnId}/receive { restock? }`. This puts the items back into stock (default) and fires
  `order.returned`.
- **Resolve**: `POST …/returns/{returnId}/resolve`, with either:
  - `{ resolution: { resolution: "refund", amountCents? } }`, which is an item refund (no second restock), or
  - `{ resolution: { resolution: "exchange", items: [{ variantId, quantity }] } }`, which creates a replacement order
    tagged `exchange` and paid by credit up to the value of the returned items.

## Risk and COD (WS-2)

`PUT /admin/orders/{id}/risk { riskLevel: "low"|"medium"|"high"|null, riskReasons?: string[], cod?: boolean }`

The risk checker (WS-2) sets this, and staff can override it. The order list filters by `riskLevel`, `cod` and `tag`.

## Draft orders and invoice links

1. Create the draft with `POST /admin/draft-orders`.
2. `POST /admin/draft-orders/{id}/send-invoice` returns `{ token, path: "/invoice/{token}" }`.
3. The buyer opens the public `GET /api/v1/invoices/{token}` and confirms with `POST /api/v1/invoices/{token}/confirm`.
   Staff can instead complete it with `POST /admin/draft-orders/{id}/complete { markAsPaid? }`.

A draft needs a customer or an email before it can become an order. COD drafts become orders paid by "Cash on
delivery".

## Documents

`POST /admin/orders/documents { kind: "invoice"|"packing_slip", ids, locale?: "en"|"bn" }` returns a base64 PDF with one
page per order. It uses a Bangla font and the shop's logo, BIN and VAT registration number (shop `metadata.bin` and
`metadata.vatRegNo`, or `taxId`).

## Known limits

- When a return is resolved with a refund for an order paid through a payments app, the refund is recorded but is not
  sent to the app. Refund through the refund route for app-paid orders.
- Order edit adjusts totals and the financial status. It does not collect or send the balance by itself.
