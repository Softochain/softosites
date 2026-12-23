/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// The routes every gateway app shares. Kept apart from server.tsx (which listens on import) so tests drive them with
// a fake ShopNex and a mocked gateway.
//
//   GET  /                          Settings page (session token)
//   POST /api/settings              Save mode + keys after testing them with the gateway; register the method
//   POST /api/test                  Test the saved keys
//   POST /payments/session          ShopNex (signed): create the payment at the gateway → hosted page
//   ALL  /x/cb/:token               The buyer back from the gateway: confirm server-side, then on to the shop
//   POST /x/ipn/:token              Gateway → app notification: confirm server-side
//   POST /payments/refund           ShopNex (signed): refund (202, done in the background)
//   POST /payments/reconcile        ShopNex (signed): a session still pending: ask the gateway
import { Hono, type Context } from 'hono'
import type {
  PaymentSessionRequest,
  ReconcileSessionRequest,
  RefundSessionRequest,
  ShopContext,
} from '@shopnex/app'
import { SettingsPage } from './settings'
import {
  GatewayError,
  type Credentials,
  type GatewayAdapter,
  type GatewayContext,
  type Mode,
  type PaymentRecord,
  type Verdict,
} from './types'
import { message, readToken, refOf, signToken } from './util'

type Requests = { payment: PaymentSessionRequest; refund: RefundSessionRequest; reconcile: ReconcileSessionRequest }

export type Logger = {
  info(obj: unknown, msg?: string): void
  warn(obj: unknown, msg?: string): void
  error(obj: unknown, msg?: string): void
}

export type GatewayDeps = {
  adapter: GatewayAdapter
  verify<K extends keyof Requests>(c: Context, kind: K): Promise<{ request: Requests[K]; shop: ShopContext }>
  forShop(instance: string, shopId: string): Promise<ShopContext>
  authenticate(c: Context): Promise<ShopContext>
  appUrl: string
  appKey: string
  log: Logger
  fetch?: typeof fetch
  /** Tests await background refunds through this */
  background?: (work: Promise<unknown>) => void
}

type Saved = { mode: Mode; values: Record<string, string>; secrets: string[]; testedAt: string | null }

export const recordKey = (sessionId: string) => `pay:${sessionId}`
const refundKey = (refundId: string) => `refund:${refundId}`

export function gatewayRoutes(deps: GatewayDeps) {
  const { adapter, log } = deps
  const f = deps.fetch ?? globalThis.fetch
  const caches = new Map<string, Map<string, unknown>>()
  const settingsKey = `gw:${adapter.id}`
  const secretKey = (name: string) => `gw:${adapter.id}:${name}`
  const routes = new Hono()

  // --- the shop's keys ---

  const saved = (shop: ShopContext) => shop.data.get<Saved>(settingsKey)

  async function contextFor(shop: ShopContext, mode?: Mode, override?: Credentials): Promise<GatewayContext> {
    const s = await saved(shop)
    if (!s && !override) throw new GatewayError(`${adapter.name} is not connected for this shop`)
    const creds: Credentials = { ...(s?.values ?? {}) }
    for (const field of adapter.fields.filter((x) => x.secret)) {
      const v = await shop.data.getSecret(secretKey(field.name))
      if (v) creds[field.name] = v
    }
    Object.assign(creds, override ?? {})
    const useMode = mode ?? s?.mode ?? 'sandbox'
    const cacheId = `${shop.instance}|${shop.shopId}|${useMode}`
    let cache = caches.get(cacheId)
    if (!cache) caches.set(cacheId, (cache = new Map()))
    return { creds, mode: useMode, fetch: f, cache }
  }

  const configure = (shop: ShopContext, ready: boolean) =>
    shop.payments.configure({
      name: adapter.name,
      gateway: adapter.gateway,
      paymentSessionUrl: `${deps.appUrl}/payments/session`,
      refundSessionUrl: `${deps.appUrl}/payments/refund`,
      reconcileSessionUrl: `${deps.appUrl}/payments/reconcile`,
      ready,
    })

  routes.get('/', async (c) => {
    const shop = await deps.authenticate(c)
    const s = await saved(shop)
    return c.html(
      <SettingsPage
        adapter={{
          name: adapter.name,
          description: adapter.description,
          fields: adapter.fields,
          keysHelp: adapter.keysHelp,
          unverified: adapter.unverified,
          refundUnsupported: adapter.refundUnsupported,
          canRefund: Boolean(adapter.refund),
        }}
        saved={s}
        ready={Boolean(s)}
      />,
    )
  })

  routes.post('/api/settings', async (c) => {
    const shop = await deps.authenticate(c)
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const mode: Mode = body.mode === 'live' ? 'live' : 'sandbox'
    const before = await saved(shop)
    const values: Record<string, string> = {}
    const secrets: Record<string, string> = {}
    for (const field of adapter.fields) {
      const typed = typeof body[field.name] === 'string' ? (body[field.name] as string).trim() : ''
      if (field.secret) {
        if (typed) secrets[field.name] = typed
        else if (!field.optional && !before?.secrets.includes(field.name)) return c.json({ error: `Enter the ${field.label}` }, 400)
      } else {
        const v = typed || before?.values[field.name] || ''
        if (!v && field.optional) continue
        if (!v) return c.json({ error: `Enter the ${field.label}` }, 400)
        values[field.name] = v
      }
    }
    let note: string
    // Anything cached for the old keys goes; what the test caches (bKash's token) is for the keys being saved
    caches.delete(`${shop.instance}|${shop.shopId}|${mode}`)
    try {
      // Kept secrets come from the shop; newly typed ones are tested before anything is stored
      note = await adapter.test(await contextFor(shop, mode, { ...values, ...secrets }))
    } catch (error) {
      return c.json({ error: `${adapter.name} rejected these keys: ${message(error)}` }, 400)
    }
    for (const [name, value] of Object.entries(secrets)) await shop.data.setSecret(secretKey(name), value)
    const allSecrets = adapter.fields.filter((x) => x.secret).map((x) => x.name)
    await shop.data.set(settingsKey, {
      mode,
      values,
      secrets: allSecrets,
      testedAt: new Date().toISOString(),
    } satisfies Saved)
    try {
      await configure(shop, true)
    } catch (error) {
      return c.json({ error: `Saved, but ShopNex didn't accept the payment method: ${message(error)}` }, 502)
    }
    return c.json({ ready: true, message: `${adapter.name} is ready (${mode}). ${note}` })
  })

  routes.post('/api/test', async (c) => {
    const shop = await deps.authenticate(c)
    try {
      const note = await adapter.test(await contextFor(shop))
      const s = await saved(shop)
      if (s) await shop.data.set(settingsKey, { ...s, testedAt: new Date().toISOString() })
      return c.json({ message: `Connection works. ${note}` })
    } catch (error) {
      return c.json({ error: `Connection failed: ${message(error)}` }, 400)
    }
  })

  // --- payments ---

  const urls = (shop: ShopContext, sessionId: string) => {
    const token = signToken(deps.appKey, adapter.id, { i: shop.instance, s: shop.shopId, p: sessionId })
    return { callbackUrl: `${deps.appUrl}/x/cb/${token}`, ipnUrl: `${deps.appUrl}/x/ipn/${token}` }
  }

  routes.post('/payments/session', async (c) => {
    const { request, shop } = await deps.verify(c, 'payment')
    try {
      const currency = request.amount.currency.toUpperCase()
      if (!adapter.currencies.includes(currency))
        throw new GatewayError(`${adapter.name} takes ${adapter.currencies.join(', ')} only, not ${currency}`)
      // ShopNex retrying the same session gets the same payment page
      const existing = await shop.data.get<PaymentRecord>(recordKey(request.id))
      if (existing && existing.status === 'created' && existing.amountCents === request.amount.cents)
        return c.json({ redirectUrl: existing.redirectUrl })
      const ctx = await contextFor(shop)
      const ref = refOf(request.id)
      const created = await adapter.create(ctx, {
        ref,
        sessionId: request.id,
        amountCents: request.amount.cents,
        currency,
        orderNumber: request.orderNumber,
        customer: request.customer,
        ...urls(shop, request.id),
      })
      const record: PaymentRecord = {
        sessionId: request.id,
        ref,
        gatewayId: created.gatewayId,
        amountCents: request.amount.cents,
        currency,
        mode: ctx.mode,
        returnUrl: request.returnUrl,
        redirectUrl: created.redirectUrl,
        status: 'created',
        notified: false,
      }
      await shop.data.set(recordKey(request.id), record)
      return c.json({ redirectUrl: created.redirectUrl })
    } catch (error) {
      log.error({ err: error, sessionId: request.id }, 'payment session failed')
      return c.json({ error: message(error) }, 502)
    }
  })

  // One confirmation at a time per session in this process: a callback and an IPN racing reach one answer
  const inFlight = new Map<string, Promise<unknown>>()
  function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const prev = inFlight.get(id) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(work)
    inFlight.set(id, next)
    void next.finally(() => inFlight.get(id) === next && inFlight.delete(id)).catch(() => {})
    return next
  }

  /** Confirms with the gateway and tells ShopNex. Idempotent: a paid and notified record calls nobody. */
  async function confirmAndSettle(
    shop: ShopContext,
    sessionId: string,
    params: Record<string, string>,
    source: 'callback' | 'ipn' | 'reconcile',
  ): Promise<PaymentRecord['status'] | 'unknown' | 'pending'> {
    return serial(sessionId, async () => {
      const record = await shop.data.get<PaymentRecord>(recordKey(sessionId))
      if (!record) return 'unknown'
      if (record.status === 'paid') {
        if (!record.notified) await notifyPaid(shop, record)
        return 'paid'
      }
      if (record.status === 'mismatch') return 'mismatch'
      let verdict: Verdict
      try {
        verdict = await adapter.confirm(await contextFor(shop, record.mode), record, { params, source })
      } catch (error) {
        log.warn({ err: error, sessionId, source }, 'could not confirm with the gateway; left pending')
        return 'pending'
      }
      return settle(shop, record, verdict)
    })
  }

  async function settle(shop: ShopContext, record: PaymentRecord, verdict: Verdict) {
    if (verdict.status === 'pending') return 'pending' as const
    if (verdict.status === 'failed') {
      if (record.status === 'failed') return 'failed' as const
      await shop.data.set(recordKey(record.sessionId), { ...record, status: 'failed', reason: verdict.reason })
      await shop.payments
        .reject(record.sessionId, verdict.reason)
        .catch((e) => log.warn({ err: e, sessionId: record.sessionId }, 'reject failed'))
      return 'failed' as const
    }
    if (verdict.amountCents !== record.amountCents || verdict.currency.toUpperCase() !== record.currency) {
      log.error(
        { sessionId: record.sessionId, expected: record.amountCents, got: verdict.amountCents, externalId: verdict.externalId },
        `AMOUNT MISMATCH: ${adapter.name} reports ${verdict.amountCents} ${verdict.currency}, the session asked ${record.amountCents} ${record.currency}. Order NOT marked paid: check it in the merchant panel`,
      )
      await shop.data.set(recordKey(record.sessionId), {
        ...record,
        status: 'mismatch',
        externalId: verdict.externalId,
        reason: 'amount mismatch',
      })
      await shop.payments
        .reject(record.sessionId, `${adapter.name} reported a different amount; check the payment in the merchant panel`)
        .catch(() => {})
      return 'mismatch' as const
    }
    const paid: PaymentRecord = {
      ...record,
      status: 'paid',
      notified: false,
      externalId: verdict.externalId,
      refundData: verdict.refundData,
    }
    // Saved before ShopNex is told, so a crash in between is retried without asking the gateway again
    await shop.data.set(recordKey(record.sessionId), paid)
    await notifyPaid(shop, paid)
    return 'paid' as const
  }

  async function notifyPaid(shop: ShopContext, record: PaymentRecord) {
    try {
      await shop.payments.resolve(record.sessionId, record.externalId, {
        cents: record.amountCents,
        currency: record.currency,
      })
      await shop.data.set(recordKey(record.sessionId), { ...record, notified: true })
    } catch (error) {
      // Retried on the next callback, IPN or reconcile
      log.error({ err: error, sessionId: record.sessionId }, 'paid at the gateway but ShopNex did not take the resolve yet')
    }
  }

  async function paramsOf(c: Context) {
    const params: Record<string, string> = {}
    for (const [k, v] of Object.entries(c.req.query())) params[k] = v
    if (c.req.method === 'POST') {
      const type = c.req.header('content-type') ?? ''
      if (type.includes('json')) {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        for (const [k, v] of Object.entries(body)) if (typeof v === 'string' || typeof v === 'number') params[k] = String(v)
      } else {
        const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
        for (const [k, v] of Object.entries(body)) if (typeof v === 'string') params[k] = v
      }
    }
    return params
  }

  routes.all('/x/cb/:token', async (c) => {
    const claims = readToken(deps.appKey, adapter.id, c.req.param('token'))
    if (!claims) return c.text('This link is not valid', 400)
    const shop = await deps.forShop(claims.i, claims.s)
    const record = await shop.data.get<PaymentRecord>(recordKey(claims.p))
    if (!record) return c.text('Unknown payment', 404)
    try {
      const outcome = await confirmAndSettle(shop, claims.p, await paramsOf(c), 'callback')
      log.info({ sessionId: claims.p, outcome }, `buyer returned from ${adapter.name}`)
    } catch (error) {
      log.error({ err: error, sessionId: claims.p }, 'confirm on return failed')
    }
    // The order page shows whatever ShopNex now knows
    return c.redirect(record.returnUrl, 303)
  })

  routes.post('/x/ipn/:token', async (c) => {
    const claims = readToken(deps.appKey, adapter.id, c.req.param('token'))
    if (!claims) return c.json({ error: 'invalid token' }, 400)
    const shop = await deps.forShop(claims.i, claims.s)
    const outcome = await confirmAndSettle(shop, claims.p, await paramsOf(c), 'ipn')
    return c.json({ ok: true, outcome })
  })

  routes.post('/payments/reconcile', async (c) => {
    const { request, shop } = await deps.verify(c, 'reconcile')
    const outcome = await confirmAndSettle(shop, request.id, {}, 'reconcile')
    return c.json({ outcome }, 202)
  })

  // --- refunds ---

  routes.post('/payments/refund', async (c) => {
    const { request, shop } = await deps.verify(c, 'refund')
    const work = refund(shop, request)
    if (deps.background) deps.background(work)
    else void work
    return c.body(null, 202)
  })

  async function refund(shop: ShopContext, request: RefundSessionRequest) {
    try {
      const done = await shop.data.get<{ status: string; externalId?: string }>(refundKey(request.id))
      if (done?.status === 'done') {
        await shop.payments.resolve(request.id, done.externalId)
        return
      }
      if (!adapter.refund)
        throw new GatewayError(adapter.refundUnsupported ?? `Refund this payment in the ${adapter.name} merchant panel`)
      const record = request.payment.sessionId
        ? await shop.data.get<PaymentRecord>(recordKey(request.payment.sessionId))
        : null
      if (!record || record.status !== 'paid') throw new GatewayError(`No paid ${adapter.name} payment to refund`)
      if (request.amount.currency.toUpperCase() !== record.currency) throw new GatewayError('Refund currency differs')
      if (request.amount.cents <= 0 || request.amount.cents > record.amountCents)
        throw new GatewayError('Refund amount is more than the payment')
      // Claimed before the gateway is called: a repeated refund request never refunds twice
      if (done?.status === 'sending') throw new GatewayError('This refund is already being sent; check the merchant panel')
      await shop.data.set(refundKey(request.id), { status: 'sending' })
      const result = await adapter.refund(await contextFor(shop, record.mode), record, {
        refundId: request.id,
        amountCents: request.amount.cents,
        currency: record.currency,
        reason: `Refund for order #${request.orderNumber}`,
      })
      await shop.data.set(refundKey(request.id), result)
      if (result.status === 'done') await shop.payments.resolve(request.id, result.externalId)
      else log.info({ refundId: request.id }, 'refund accepted, not settled yet')
    } catch (error) {
      log.error({ err: error, refundId: request.id }, 'refund failed')
      await shop.payments
        .reject(request.id, message(error))
        .catch((e) => log.error({ err: e, refundId: request.id }, 'reject refund failed'))
    }
  }

  return { routes, configure, contextFor }
}
