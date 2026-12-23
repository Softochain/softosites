// Helpers for the courier apps' tests: a fake shop (in-memory data and a fake ShopNex admin API) and a mocked courier
// transport. No real network, no real credentials.
import type { ShopLike } from './service'
import type { CourierCtx } from './types'

export type FakeOrder = Record<string, any> & { id: string }

export function fakeShop(orders: FakeOrder[] = [], opts: { failFulfill?: boolean } = {}) {
  const kv = new Map<string, unknown>()
  const secrets = new Map<string, string>()
  const byId = new Map(orders.map((o) => [o.id, o]))
  const calls: { method: string; path: string; body?: unknown }[] = []
  const shop = {
    instance: 'https://shop.test',
    shopId: 'shop1',
    data: {
      get: async (k: string) => kv.get(k),
      set: async (k: string, v: unknown) => void kv.set(k, v),
      delete: async (k: string) => void (kv.delete(k), secrets.delete(k)),
      getSecret: async (k: string) => secrets.get(k) ?? null,
      setSecret: async (k: string, v: string) => void secrets.set(k, v),
    },
    admin: {
      get: async (path: string) => {
        calls.push({ method: 'GET', path })
        const order = byId.get(path.split('/')[2] ?? '')
        if (!order) throw new Error(`404 ${path}`)
        return structuredClone(order)
      },
      post: async (path: string, body?: unknown) => {
        calls.push({ method: 'POST', path, body })
        if (opts.failFulfill && path.endsWith('/fulfill')) throw new Error('500 fulfil failed')
        const order = byId.get(path.split('/')[2] ?? '')
        if (path.endsWith('/fulfill') && order) order.fulfillmentStatus = 'fulfilled'
        if (path.endsWith('/mark-as-paid') && order) order.financialStatus = 'paid'
        return {}
      },
      patch: async (path: string, body?: unknown) => {
        calls.push({ method: 'PATCH', path, body })
        throw new Error('400 custom field not defined')
      },
    },
  } as unknown as ShopLike
  return { shop, kv, secrets, calls, orders: byId }
}

export const order = (n: number, extra: Record<string, unknown> = {}): FakeOrder => ({
  id: `o${n}`,
  orderNumber: n,
  email: 'a@b.test',
  currency: 'BDT',
  financialStatus: 'pending',
  fulfillmentStatus: 'unfulfilled',
  cancelledAt: null,
  totalCents: 125_050,
  shippingAddress: { firstName: 'Rahim', lastName: 'Uddin', address1: 'House 5, Road 3, Dhanmondi', city: 'Dhaka', province: 'Dhaka', zip: '1209', phone: '+8801712345678' },
  items: [{ title: 'Mug', quantity: 2 }],
  ...extra,
})

export type Call = { url: string; method: string; headers: Record<string, string>; body: any }

/** A courier transport that answers from a handler and records every call */
export function mockTransport(handler: (call: Call) => { status?: number; body?: unknown } | Response) {
  const calls: Call[] = []
  const sleeps: number[] = []
  const transport: Pick<CourierCtx, 'fetch' | 'sleep'> = {
    fetch: (async (input: URL | string, init: RequestInit = {}) => {
      const raw = typeof init.body === 'string' ? init.body : undefined
      const call: Call = {
        url: String(input),
        method: init.method ?? 'GET',
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
        body: raw ? JSON.parse(raw) : undefined,
      }
      calls.push(call)
      const out = handler(call)
      if (out instanceof Response) return out
      return new Response(out.body === undefined ? '' : JSON.stringify(out.body), { status: out.status ?? 200 })
    }) as typeof fetch,
    sleep: async (ms) => void sleeps.push(ms),
  }
  return { transport, calls, sleeps }
}

/** A service on an in-memory database with the app's own migrations, wired to a fake shop */
export async function harness(options: {
  adapter: import('./types').CourierAdapter
  schema: string
  migrationsFolder: () => string
  transport: Pick<CourierCtx, 'fetch' | 'sleep'>
  orders?: FakeOrder[]
  failFulfill?: boolean
}) {
  const { openAppDatabase } = await import('@shopnex/app/store')
  const { courierTables } = await import('./schema')
  const { openStore } = await import('./store')
  const { createService } = await import('./service')
  const database = await openAppDatabase({ schema: options.schema, databaseUrl: 'pglite:memory' })
  await database.migrate(options.migrationsFolder())
  const store = openStore(database.db, courierTables(options.schema))
  const logs: unknown[][] = []
  const service = createService({
    adapter: options.adapter,
    store,
    appUrl: 'https://app.test',
    log: { info: (...a) => void logs.push(a), warn: (...a) => void logs.push(a), error: (...a) => void logs.push(a) },
    transport: options.transport,
  })
  const shop = fakeShop(options.orders ?? [], { failFulfill: options.failFulfill })
  service.useShops(async () => shop.shop)
  return { service, store, database, logs, ...shop }
}
