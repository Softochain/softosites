// Test harness: the shared routes with a fake ShopNex shop (data, secrets, payments calls recorded) and a scripted
// gateway (mocked fetch). No network: every gateway call goes through `gateway.handle`.
import type { ShopContext } from '@shopnex/app'
import { gatewayRoutes } from './routes'
import type { GatewayAdapter } from './types'

export type Call = { method: string; url: URL; headers: Headers; body: string }
type Handler = (call: Call) => unknown | Promise<unknown>

export function mockGateway() {
  const calls: Call[] = []
  const routes: { match: (c: Call) => boolean; handler: Handler; status: number }[] = []
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const call: Call = {
      method: init.method ?? 'GET',
      url,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : '',
    }
    calls.push(call)
    // The latest matching route wins, so a test can override an earlier answer
    const route = [...routes].reverse().find((r) => r.match(call))
    if (!route) return new Response(JSON.stringify({ error: `no mock for ${call.method} ${url.pathname}` }), { status: 599 })
    const out = await route.handler(call)
    return new Response(JSON.stringify(out), { status: route.status, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
  return {
    fetch,
    calls,
    on(path: string | RegExp, handler: Handler, status = 200) {
      const match = (c: Call) => (typeof path === 'string' ? c.url.pathname.endsWith(path) : path.test(c.url.pathname))
      routes.push({ match, handler, status })
    },
    to: (path: string) => calls.filter((c) => c.url.pathname.endsWith(path)),
  }
}

export const SESSION_ID = '0b9f6c3e-8a51-4c47-9a2e-5d2f3b1c7e90'
export const REFUND_ID = '7e1d2c3b-4a59-4f68-8e7d-6c5b4a392817'
export const APP_URL = 'https://bdpay.test'

export function harness(adapter: GatewayAdapter) {
  const gateway = mockGateway()
  const store = new Map<string, unknown>()
  const secrets = new Map<string, string>()
  const calls = {
    resolve: [] as unknown[][],
    reject: [] as unknown[][],
    configure: [] as unknown[],
  }
  /** Make the next N resolve calls fail (ShopNex down) */
  const faults = { resolve: 0 }
  const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v))
  const shop = {
    instance: 'https://shop.test',
    shopId: 'shop_1',
    data: {
      get: async (k: string) => clone(store.get(k)) ?? null,
      set: async (k: string, v: unknown) => void store.set(k, clone(v)),
      delete: async (k: string) => void store.delete(k),
      getSecret: async (k: string) => secrets.get(k) ?? null,
      setSecret: async (k: string, v: string) => void secrets.set(k, v),
    },
    payments: {
      resolve: async (...args: unknown[]) => {
        if (faults.resolve > 0) {
          faults.resolve--
          throw new Error('ShopNex unavailable')
        }
        calls.resolve.push(args)
      },
      reject: async (...args: unknown[]) => void calls.reject.push(args),
      attemptFailed: async () => {},
      configure: async (cfg: unknown) => void calls.configure.push(cfg),
    },
  } as unknown as ShopContext
  const background: Promise<unknown>[] = []
  const quiet = { info() {}, warn() {}, error() {} }
  const logged: string[] = []
  const gw = gatewayRoutes({
    adapter,
    verify: (async (c: { req: { json(): Promise<unknown> } }) => ({ request: await c.req.json(), shop })) as never,
    forShop: async () => shop,
    authenticate: async () => shop,
    appUrl: APP_URL,
    appKey: 'test-app-key-0123456789abcdef0123456789',
    log: { ...quiet, error: (_o: unknown, msg?: string) => void logged.push(msg ?? '') },
    fetch: gateway.fetch,
    background: (w) => void background.push(w),
  })
  const req = (path: string, init?: RequestInit) => gw.routes.request(`${APP_URL}${path}`, init)
  const json = (path: string, body: unknown) =>
    req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  return {
    gateway,
    shop,
    store,
    secrets,
    calls,
    faults,
    logged,
    req,
    json,
    /** Saves (and tests) keys through the settings form */
    connect: (values: Record<string, string>, mode: 'sandbox' | 'live' = 'sandbox') => json('/api/settings', { mode, ...values }),
    /** ShopNex asks for a payment page */
    session: (cents: number, currency = 'BDT', id = SESSION_ID) =>
      json('/payments/session', {
        kind: 'payment',
        id,
        instance: 'https://shop.test',
        shopId: 'shop_1',
        orderId: 'ord_1',
        orderNumber: 1001,
        amount: { cents, currency },
        customer: { email: 'buyer@example.com', name: 'Buyer' },
        returnUrl: 'https://shop.test/orders/ord_1',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
    /** The signed callback / IPN URLs the adapter was given for this session */
    urls: (path: '/x/cb/' | '/x/ipn/') => {
      const all = gateway.calls.map((c) => c.body + c.url.search).join(' ')
      const m = new RegExp(`${APP_URL.replace(/\./g, '\\.')}${path}([A-Za-z0-9_.-]+)`).exec(decodeURIComponent(all))
      if (!m) throw new Error(`no ${path} URL was sent to the gateway`)
      return `${path}${m[1]}`
    },
    form: (path: string, fields: Record<string, string>) =>
      req(path, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      }),
    refund: (cents: number, currency = 'BDT', id = REFUND_ID) =>
      json('/payments/refund', {
        kind: 'refund',
        id,
        instance: 'https://shop.test',
        shopId: 'shop_1',
        orderId: 'ord_1',
        orderNumber: 1001,
        amount: { cents, currency },
        payment: { sessionId: SESSION_ID },
      }),
    reconcile: (id = SESSION_ID) => json('/payments/reconcile', { kind: 'reconcile', id }),
    flush: async () => {
      while (background.length) await background.shift()
    },
  }
}
