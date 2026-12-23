// Purchase, sent from the server when an order is placed: listens to the orders' `order.event` hook and writes the
// outbox rows inside the order's own transaction, so an order that rolls back sends nothing and a committed one is
// never lost. The browser fires the same event with the same id (`order_<id>`); platforms keep one.
import { eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { orderEvent } from '@shopnex/orders'
import { readConfig, serverReady } from './config'
import { hashedUser, purchaseEventId, type TrackedEvent } from './events'
import { marketingSettings } from './marketing.schema'
import { enqueue } from './queue'
import { createLogger } from '@shopnex/log'

const log = createLogger('marketing')

type Order = {
  id: string
  email: string
  phone: string | null
  currency: string
  totalCents: number
  customerId: string | null
  createdAt: Date
  items: { productId: string | null; variantId: string | null; title: string; variantTitle: string | null; sku: string | null; unitPriceCents: number; quantity: number }[]
}

export function purchaseEvent(order: Order, phoneCountryCode = ''): TrackedEvent {
  return {
    name: 'Purchase',
    eventId: purchaseEventId(order.id),
    time: Math.floor(order.createdAt.getTime() / 1000),
    value: order.totalCents / 100,
    currency: order.currency,
    orderId: order.id,
    orderRef: order.id,
    items: order.items.map((i) => ({
      id: i.productId ?? i.sku ?? i.title,
      name: i.title,
      ...(i.variantTitle && { variant: i.variantTitle }),
      price: i.unitPriceCents / 100,
      quantity: i.quantity,
    })),
    user: hashedUser({ email: order.email, phone: order.phone, customerId: order.customerId }, phoneCountryCode),
  }
}

export async function onOrderCreated(conn: Conn, shopId: string, load: () => Promise<Order | null>) {
  const [row] = await conn.select().from(marketingSettings).where(eq(marketingSettings.shopId, shopId))
  if (!row) return
  const config = readConfig(row.config)
  const ready = serverReady(config, { meta: !!row.metaAccessToken, ga4: !!row.ga4ApiSecret, tiktok: !!row.tiktokAccessToken })
  const platforms = (Object.keys(ready) as (keyof typeof ready)[]).filter((p) => ready[p])
  if (!platforms.length) return
  const order = await load()
  if (!order) return
  await enqueue(conn, shopId, platforms, purchaseEvent(order, config.phoneCountryCode))
}

let registered = false
export function registerPurchaseHook() {
  if (registered) return
  registered = true
  orderEvent.on('marketing.purchase', async (conn, { shopId, event, load }) => {
    if (event !== 'order.created') return
    // In a savepoint: a marketing problem must never fail the checkout it rides on
    try {
      await conn.transaction((sp) => onOrderCreated(sp, shopId, load as () => Promise<Order | null>))
    } catch (error) {
      log.error({ shopId, err: error instanceof Error ? error.message : String(error) }, 'could not queue the purchase event')
    }
  })
}
