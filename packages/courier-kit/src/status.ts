import type { CourierStatus, FulfilmentEventKind } from './types'

const TERMINAL = new Set<CourierStatus>(['delivered', 'returned', 'cancelled'])
/** on_hold and failed attempts can happen at any point before a terminal status and don't move the parcel on */
const LATERAL = new Set<CourierStatus>(['on_hold', 'failed'])
const RANK: Partial<Record<CourierStatus, number>> = {
  booked: 0,
  picked_up: 1,
  in_transit: 2,
  out_for_delivery: 3,
  returning: 5,
  partial_delivered: 6,
  delivered: 8,
  returned: 8,
  cancelled: 8,
}

export const isTerminal = (s: CourierStatus) => TERMINAL.has(s)

/**
 * Whether a status update may replace the current one. Couriers retry webhooks and deliver them out of order, so a
 * parcel never goes back (in_transit does not follow delivered), and a repeat is not a change.
 */
export function canTransition(from: CourierStatus, to: CourierStatus): boolean {
  if (from === to) return false
  if (TERMINAL.has(from)) return false
  if (LATERAL.has(to)) return true
  if (LATERAL.has(from)) return true
  // A partly delivered parcel's rest comes back
  if (from === 'partial_delivered') return to === 'returning' || to === 'returned'
  return (RANK[to] ?? 0) > (RANK[from] ?? 0)
}

/** The fulfilment event a status stands for (null: recorded on the consignment, nothing for the order to react to) */
export function eventFor(status: CourierStatus): FulfilmentEventKind | null {
  switch (status) {
    case 'picked_up':
      return 'shipped'
    case 'in_transit':
    case 'out_for_delivery':
      return 'in_transit'
    case 'delivered':
    case 'partial_delivered':
      return 'delivered'
    case 'returned':
      return 'returned'
    case 'cancelled':
      return 'cancelled'
    default:
      return null
  }
}

/** The events to publish for a new status, in order: a parcel seen in transit or delivered was shipped first */
export function eventsFor(status: CourierStatus): FulfilmentEventKind[] {
  const kind = eventFor(status)
  if (!kind) return []
  return kind === 'in_transit' || kind === 'delivered' ? ['shipped', kind] : [kind]
}

export const STATUS_LABEL: Record<CourierStatus, string> = {
  booked: 'Booked',
  picked_up: 'Picked up',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  on_hold: 'On hold',
  delivered: 'Delivered',
  partial_delivered: 'Partly delivered',
  returning: 'Returning',
  returned: 'Returned',
  cancelled: 'Cancelled',
  failed: 'Delivery failed',
}
