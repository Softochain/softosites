// What each order line can still go through (ship, refund, return), worked out the way the server checks it
// (modules/orders: fulfillable(), refund(), requestReturn(), edit())
import type { Outputs } from '@/lib/orpc'

export type Order = Outputs['admin']['orders']['get']
export type OrderItem = Order['items'][number]
export type OrderReturn = Order['returns'][number]

/** Returns that still hold their units (not rejected, refunded, exchanged or cancelled) */
const OPEN_RETURN: OrderReturn['status'][] = ['requested', 'approved', 'received']

/** Units not shipped yet and not cancelled */
export const toShip = (item: OrderItem) => Math.max(0, item.quantity - item.fulfilledQuantity - item.cancelledQuantity)

/** Units not refunded yet (shipped or not) */
export const refundableUnits = (item: OrderItem) => Math.max(0, item.quantity - item.refundedQuantity)

/** Shipped units that are not refunded and not in a return still open */
export function returnableUnits(order: Order, item: OrderItem) {
  const pending = order.returns
    .filter((r) => OPEN_RETURN.includes(r.status))
    .flatMap((r) => r.lines)
    .filter((l) => l.orderItemId === item.id)
    .reduce((sum, l) => sum + l.quantity, 0)
  return Math.max(0, item.fulfilledQuantity - (item.refundedQuantity - item.cancelledQuantity) - pending)
}

/** The lowest quantity an edit can set: what shipped or was refunded stays on the order */
export const editFloor = (item: OrderItem) =>
  Math.max(item.fulfilledQuantity + item.cancelledQuantity, item.refundedQuantity)

/** Something is shipped (and not back as undelivered): the order can no longer be cancelled, as the server checks */
export const anythingShipped = (order: Order) =>
  order.fulfillmentStatus !== 'unfulfilled' || order.items.some((i) => i.fulfilledQuantity > 0)

/** What the order took and has not given back (a refund on its way is already spoken for) */
export function refundableCents(order: Order) {
  let left = 0
  for (const t of order.transactions) {
    if (t.status === 'success' && (t.kind === 'sale' || t.kind === 'capture')) left += t.amountCents
    if ((t.status === 'success' || t.status === 'pending') && t.kind === 'refund') left -= t.amountCents
  }
  return Math.max(0, left)
}

export const itemLabel = (item: Pick<OrderItem, 'title' | 'variantTitle'>) =>
  item.variantTitle ? `${item.title} (${item.variantTitle})` : item.title

/** A whole number in [0, max], from a number input (empty or junk: 0) */
export const clampQty = (value: number, max: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(0, Math.trunc(value))) : 0

/** Classes that make a control at least 40 px tall on phones */
export const TAP = 'max-sm:h-10'
/** Dialog body for long forms: scrolls inside the screen, wider on desktop */
export const WIDE_DIALOG = 'max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg'
