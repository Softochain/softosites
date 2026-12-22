// A ShopNex order → what a courier needs to book a parcel.
import { normalizePhone } from './phone'
import type { BookingInput } from './types'

export type OrderLike = {
  id: string
  orderNumber: number
  email?: string | null
  phone?: string | null
  currency?: string
  financialStatus?: string
  fulfillmentStatus?: string
  cancelledAt?: string | null
  totalCents: number
  /** Present on some versions of the API; used when it is there */
  paidCents?: number
  note?: string | null
  customFields?: Record<string, string | number | boolean>
  shippingAddress?: {
    firstName?: string | null
    lastName?: string | null
    address1?: string | null
    address2?: string | null
    city?: string | null
    province?: string | null
    zip?: string | null
    phone?: string | null
  } | null
  items?: {
    title?: string | null
    name?: string | null
    sku?: string | null
    quantity: number
    unitPriceCents?: number
    /** Not in the order model yet (catalog work adds weight): used when it appears */
    weightGrams?: number | null
  }[]
}

export class BookingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BookingError'
  }
}

export type BookingSettings = { defaultWeightGrams: number; referencePrefix: string }

/** Cash the courier collects: the order total unless it is already paid (whole taka, rounded up so nothing is short) */
export function dueTaka(order: OrderLike): number {
  const status = order.financialStatus ?? 'pending'
  if (status === 'paid' || status === 'refunded' || status === 'voided') return 0
  const paid = status === 'partially_paid' || status === 'partially_refunded' ? (order.paidCents ?? 0) : 0
  return Math.max(0, Math.ceil((order.totalCents - paid) / 100))
}

/** Reasons an order can't be booked, or null */
export function bookable(order: OrderLike): string | null {
  if (order.cancelledAt) return 'The order is cancelled'
  if (order.fulfillmentStatus === 'fulfilled') return 'The order is already fulfilled'
  return null
}

export function buildBooking(order: OrderLike, settings: BookingSettings): BookingInput {
  const problem = bookable(order)
  if (problem) throw new BookingError(problem)
  if (order.currency && order.currency !== 'BDT') {
    throw new BookingError(`Bangladesh couriers collect BDT, this order is in ${order.currency}`)
  }
  const to = order.shippingAddress
  if (!to) throw new BookingError('The order has no shipping address')
  const phone = normalizePhone(to.phone) ?? normalizePhone(order.phone)
  if (!phone) throw new BookingError('The recipient has no valid Bangladesh mobile number (01XXXXXXXXX)')
  const name = [to.firstName, to.lastName].filter(Boolean).join(' ').trim()
  if (!name) throw new BookingError('The shipping address has no recipient name')
  const address = [to.address1, to.address2].filter(Boolean).join(', ').trim()
  if (!address) throw new BookingError('The shipping address has no street address')

  const items = order.items ?? []
  const itemCount = Math.max(1, items.reduce((n, i) => n + i.quantity, 0))
  const grams = items.reduce((g, i) => g + (i.weightGrams && i.weightGrams > 0 ? i.weightGrams * i.quantity : settings.defaultWeightGrams * i.quantity), 0)
  const description = items
    .map((i) => `${i.title ?? i.name ?? i.sku ?? 'Item'} x${i.quantity}`)
    .join(', ')
    .slice(0, 200)
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    reference: `${settings.referencePrefix}${order.orderNumber}`,
    recipient: {
      name,
      phone,
      address,
      city: to.city?.trim() ?? '',
      zone: to.province?.trim() ?? '',
      zip: to.zip?.trim() ?? '',
    },
    codAmount: dueTaka(order),
    weightKg: Math.max(0.5, Math.round(((grams || settings.defaultWeightGrams) / 1000) * 100) / 100),
    itemCount,
    valueAmount: Math.max(1, Math.ceil(order.totalCents / 100)),
    description: description || 'Order items',
    note: (order.note ?? '').slice(0, 200),
    location: {},
  }
}
