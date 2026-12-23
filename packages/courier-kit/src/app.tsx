/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// The courier app's server and admin page, the same for every courier. A courier's package supplies its adapter
// (src/adapter.ts), its database schema name and migrations folder, and calls startCourierApp().
//
//   GET  /                              Settings and orders page (session token)
//   POST /api/connect                   Save credentials (checked with the courier first) and the sandbox/live mode
//   POST /api/disconnect                Forget the credentials
//   POST /api/settings                  Mode, pickup store, default weight, options
//   POST /api/webhook-secret            Courier-issued webhook secret (couriers that hand one out)
//   GET  /api/locations                 City / zone / area lists from the courier (?kind=&parent=)
//   POST /api/orders/:id/book           Book one order
//   POST /api/book-all                  Book every unbooked, unfulfilled order on the page (up to 50)
//   POST /api/orders/:id/cancel         Cancel at the courier; /mark-cancelled records one cancelled in its portal
//   POST /api/orders/:id/reset          Forget a failed booking so it can be tried again
//   POST /api/sync                      Ask the courier for the latest status now
//   POST /hooks/:token                  The courier's webhook (the shop is told by the token in the address)
//   GET  /label/:token                  Printable parcel label (unguessable address)
//   (every 10 minutes)                  Polling fallback
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createShopnexApp, createLogger } from '@shopnex/app'
import { openAppDatabase } from '@shopnex/app/store'
import type { OrderLike } from './booking'
import { createService, UserError, type ShopLike } from './service'
import { courierTables } from './schema'
import { openStore } from './store'
import { LabelPage, SettingsPage, type OrderRow } from './settings'
import type { CourierAdapter, Credentials, LocationKind, Place } from './types'

export type CourierAppOptions = {
  adapter: CourierAdapter
  /** Env var prefix, e.g. PATHAO: PATHAO_APP_URL, PATHAO_APP_KEY */
  envPrefix: string
  defaultPort: number
  schema: string
  /** The app's drizzle/ folder */
  migrationsFolder: () => string
  /** The app's icon.svg text (read in the app's own server.tsx so the bundler inlines it) */
  icon: string
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const body = async (c: { req: { json(): Promise<unknown> } }) =>
  ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>

export async function startCourierApp(options: CourierAppOptions) {
  const { adapter } = options
  const log = createLogger(adapter.id)
  const APP_URL = (process.env[`${options.envPrefix}_APP_URL`] || `http://localhost:${options.defaultPort}`).replace(/\/$/, '')
  const PORT = Number(process.env.PORT || new URL(APP_URL).port || options.defaultPort)

  const database = await openAppDatabase({ schema: options.schema })
  await database.migrate(options.migrationsFolder())
  const store = openStore(database.db, courierTables(options.schema))
  const service = createService({
    adapter,
    store,
    appUrl: APP_URL,
    log: {
      info: (...a: unknown[]) => log.info(a.map(String).join(" ")),
      warn: (...a: unknown[]) => log.warn(a.map(String).join(" ")),
      error: (...a: unknown[]) => log.error(a.map(String).join(" ")),
    },
  })

  const shopnex = createShopnexApp({
    icon: options.icon,
    clientId: `app_${adapter.id}`,
    appUrl: APP_URL,
    appKey: process.env[`${options.envPrefix}_APP_KEY`],
  })
  service.useShops((owner) => shopnex.forShop(owner.instance, owner.shopId))

  const app = new Hono()
  app.route('/', shopnex.routes)

  // --- the settings page ---

  async function ordersFor(shop: ShopLike): Promise<OrderRow[]> {
    const [list, consignments] = await Promise.all([
      shop.admin
        .get<{ items: OrderLike[] }>('/orders?fulfillmentStatus=unfulfilled&cancelled=false&limit=50')
        .then((r) => r.items ?? [])
        .catch(() => [] as OrderLike[]),
      store.list(shop as never, 100),
    ])
    const byOrder = new Map(consignments.map((c) => [c.orderId, c]))
    const rows: OrderRow[] = list.map((o) => {
      const to = o.shippingAddress
      return {
        orderId: o.id,
        orderNumber: o.orderNumber,
        name: [to?.firstName, to?.lastName].filter(Boolean).join(' ') || o.email || '',
        city: to?.city ?? '',
        financialStatus: o.financialStatus ?? '',
        totalCents: o.totalCents,
        consignment: byOrder.get(o.id) ?? null,
      }
    })
    // Parcels booked for orders that have since been fulfilled (shipped) stay visible too
    const listed = new Set(rows.map((r) => r.orderId))
    for (const c of consignments) {
      if (!listed.has(c.orderId)) {
        rows.push({
          orderId: c.orderId,
          orderNumber: c.orderNumber,
          name: c.recipientName,
          city: '',
          financialStatus: '',
          totalCents: c.codAmount * 100,
          consignment: c,
        })
      }
    }
    return rows.sort((a, b) => b.orderNumber - a.orderNumber)
  }

  app.get('/', async (c) => {
    const shop = await shopnex.authenticate(c)
    const cfg = await service.config(shop)
    const connection = await service.connection(shop)
    let stores: Place[] = []
    let storeError: string | null = null
    if (connection.connected && adapter.capabilities.stores) {
      try {
        stores = await adapter.listStores((await service.ctxFor(shop, cfg)).ctx)
      } catch (error) {
        storeError = message(error)
      }
    }
    const secret = adapter.webhookSecret === 'none' ? null : await service.webhookSecret(shop)
    const hook = adapter.capabilities.webhook ? `${APP_URL}/hooks/${await store.hookToken(shop)}` : null
    return c.html(
      <SettingsPage
        adapter={adapter}
        config={cfg}
        connection={connection}
        stores={stores}
        storeError={storeError}
        webhook={hook ? { url: hook, secret } : null}
        orders={connection.connected ? await ordersFor(shop) : []}
      />,
    )
  })

  const wrap = async (fn: () => Promise<unknown>) => {
    try {
      return { status: 200 as const, json: (await fn()) ?? { ok: true } }
    } catch (error) {
      if (error instanceof UserError) return { status: 400 as const, json: { error: error.message } }
      log.error({ err: error }, 'request failed')
      return { status: 500 as const, json: { error: 'Something went wrong. Try again.' } }
    }
  }

  app.post('/api/connect', async (c) => {
    const shop = await shopnex.authenticate(c)
    const input = await body(c)
    const creds: Credentials = {}
    for (const f of adapter.credentialFields) creds[f.name] = text(input[f.name])
    const mode = input.mode === 'live' ? 'live' : 'sandbox'
    const r = await wrap(() => service.connect(shop, creds, mode))
    return c.json(r.json, r.status)
  })

  app.post('/api/disconnect', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(() => service.disconnect(shop))
    return c.json(r.json, r.status)
  })

  app.post('/api/settings', async (c) => {
    const shop = await shopnex.authenticate(c)
    const input = await body(c)
    const r = await wrap(async () => {
      await service.updateSettings(shop, {
        mode: input.mode === 'live' ? 'live' : input.mode === 'sandbox' ? 'sandbox' : undefined,
        storeId: typeof input.storeId === 'string' ? input.storeId : undefined,
        defaultWeightGrams: input.defaultWeightGrams === undefined ? undefined : Number(input.defaultWeightGrams),
        markPaidOnDelivery: typeof input.markPaidOnDelivery === 'boolean' ? input.markPaidOnDelivery : undefined,
        referencePrefix: typeof input.referencePrefix === 'string' ? input.referencePrefix.trim() : undefined,
        acceptUnverified: typeof input.acceptUnverified === 'boolean' ? input.acceptUnverified : undefined,
      })
    })
    return c.json(r.json, r.status)
  })

  app.post('/api/webhook-secret', async (c) => {
    const shop = await shopnex.authenticate(c)
    const secret = text((await body(c)).secret)
    if (!secret) return c.json({ error: `Paste the webhook secret ${adapter.name} gave you` }, 400)
    await service.setWebhookSecret(shop, secret)
    return c.json({ ok: true })
  })

  app.get('/api/locations', async (c) => {
    const shop = await shopnex.authenticate(c)
    const kind = c.req.query('kind') as LocationKind
    if (!['city', 'zone', 'area'].includes(kind)) return c.json({ error: 'kind is city, zone or area' }, 400)
    const r = await wrap(async () => ({
      places: await adapter.listLocations((await service.ctxFor(shop)).ctx, kind, c.req.query('parent') || undefined),
    }))
    return c.json(r.json, r.status)
  })

  app.post('/api/orders/:id/book', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(async () => {
      const row = await service.book(shop, c.req.param('id'))
      return { ok: true, message: `Booked: ${row.trackingCode ?? row.consignmentId}` }
    })
    return c.json(r.json, r.status)
  })

  app.post('/api/book-all', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(async () => {
      const todo = (await ordersFor(shop)).filter((o) => !o.consignment || o.consignment.state === 'failed' || o.consignment.status === 'cancelled')
      if (todo.length === 0) throw new UserError('Every unfulfilled order is already booked')
      const results = await service.bookMany(shop, todo.map((o) => o.orderId))
      const ok = results.filter((x) => x.ok).length
      const failed = results.filter((x) => !x.ok)
      return {
        ok: failed.length === 0,
        message: `Booked ${ok} of ${results.length}${failed.length ? `. First problem: ${failed[0]!.error}` : ''}`,
        results,
      }
    })
    return c.json(r.json, r.status)
  })

  app.post('/api/orders/:id/cancel', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(async () => {
      await service.cancel(shop, c.req.param('id'))
      return { ok: true, message: 'Parcel cancelled' }
    })
    return c.json(r.json, r.status)
  })

  app.post('/api/orders/:id/mark-cancelled', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(async () => {
      await service.cancel(shop, c.req.param('id'), { localOnly: true })
      return { ok: true, message: 'Marked cancelled' }
    })
    return c.json(r.json, r.status)
  })

  app.post('/api/orders/:id/reset', async (c) => {
    const shop = await shopnex.authenticate(c)
    await store.drop(shop as never, c.req.param('id'))
    return c.json({ ok: true })
  })

  app.post('/api/sync', async (c) => {
    const shop = await shopnex.authenticate(c)
    const r = await wrap(async () => {
      const changed = await service.pollShop(shop)
      return { ok: true, message: changed ? `${changed} parcel(s) updated` : 'Nothing has changed' }
    })
    return c.json(r.json, r.status)
  })

  // --- the courier → app ---

  app.post('/hooks/:token', async (c) => {
    const rawBody = await c.req.text()
    const result = await service.handleWebhook(c.req.param('token'), { headers: c.req.raw.headers, rawBody })
    for (const [k, v] of Object.entries(result.headers ?? {})) c.header(k, v)
    return c.json(result.body, result.status as 200)
  })

  app.get('/label/:token', async (c) => {
    const row = await store.byLabelToken(c.req.param('token'))
    if (!row || row.state !== 'booked') return c.text('Not found', 404)
    return c.html(<LabelPage courier={adapter.name} row={row} />)
  })

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    log.error({ err: error }, 'unhandled error')
    return c.json({ error: 'Something went wrong' }, 500)
  })

  setInterval(() => void service.pollAll().catch((error) => log.error({ err: error }, 'poll failed')), 10 * 60_000).unref()

  serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST || undefined }, () =>
    log.info('%s app on %s (port %s)', adapter.name, APP_URL, PORT),
  )
}
