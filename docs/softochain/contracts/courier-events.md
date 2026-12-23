# Courier events → order (contract for WS-3 and the email thread)

The courier apps turn each courier's statuses into five events. They are the only thing the order and email sides need to know.

| Event | Meaning | Emitted when the courier status is |
|---|---|---|
| `shipped` | The parcel left the merchant | picked up, or any later state (in transit, delivered), so it is never skipped |
| `in_transit` | On its way | in transit, out for delivery |
| `delivered` | Reached the customer | delivered, partial delivered |
| `returned` | Back with the merchant | returned |
| `cancelled` | The booking was cancelled | cancelled |

Hold, failed attempt and returning move the parcel but emit nothing. Each event is recorded once per order
(unique on shop, order, kind) in the app's own `events` table, with the courier's raw status, so a repeated webhook changes nothing.

## What the apps do to the order today

Core has no delivered/returned/cancelled endpoint yet, so the apps use what exists:

1. `shipped`: `POST /orders/{id}/fulfill` with `{ trackingCompany: "<Pathao|Steadfast|RedX|Paperfly>", trackingNumber, trackingUrl? }` (skipped if the order is already fulfilled or cancelled).
2. `delivered`: when the shop switched on "mark COD orders paid on delivery", `POST /orders/{id}/mark-as-paid` (only while the order is pending/authorized).
3. Every event: `PATCH /orders/{id}` with `customFields { courier, courier_status, courier_tracking }`. This works only if the shop defined those custom fields (Settings → Custom fields); a failure is ignored.

## What WS-3 can take over

Delivered, returned and cancelled have nowhere to land. When core adds them (an order event or a fulfilment-status endpoint), change one function:
`publish()` in `packages/courier-kit/src/service.ts`. It receives `(shop, orderId, kind, status)` and an event stays unapplied (and is retried every poll) until `publish` succeeds, so nothing is lost while the endpoint does not exist.
