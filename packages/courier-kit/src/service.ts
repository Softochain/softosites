// What a courier app does for a shop: connect, book from an order, cancel, and keep order status in step with the
// courier (webhook first, polling as the fallback). No HTTP framework in here: server.tsx wires it to routes.
import type { ShopContext } from '@shopnex/app'
import { BookingError, buildBooking, type OrderLike } from './booking'
import { defaultCtxParts, scrub } from './http'
import type { Store } from './store'
import { canTransition, eventsFor, isTerminal, STATUS_LABEL } from './status'
import {
  CourierError,
  type BookingInput,
  type BookingResult,
  type CourierAdapter,
  type CourierCtx,
  type CourierStatus,
  type Credentials,
  type FulfilmentEventKind,
  type Mode,
  type StatusUpdate,
} from './types'

/** The parts of a shop the service uses: lets tests pass a small fake */
export type ShopLike = Pick<ShopContext, 'instance' | 'shopId' | 'data'> & {
  admin: Pick<ShopContext['admin'], 'get' | 'post' | 'patch'>
}

export type Config = {
  mode: Mode
  storeId: string
  storeName: string
  defaultWeightGrams: number
  /** Delivered COD orders are marked paid in ShopNex */
  markPaidOnDelivery: boolean
  referencePrefix: string
  /** For adapters that `requiresOptIn`: the merchant has said they know the integration is untested */
  acceptUnverified: boolean
}

export const DEFAULT_CONFIG: Config = {
  mode: 'sandbox',
  storeId: '',
  storeName: '',
  defaultWeightGrams: 500,
  markPaidOnDelivery: false,
  referencePrefix: 'SN-',
  acceptUnverified: false,
}

const CONFIG_KEY = 'config'
const CREDS_KEY = 'credentials'
const SECRET_KEY = 'webhook_secret'

export type Log = {
  info: (...a: unknown[]) => void
  warn: (...a: unknown[]) => void
  error: (...a: unknown[]) => void
}

export type Service = ReturnType<typeof createService>

export class UserError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserError'
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
export function createService(deps: {
  adapter: CourierAdapter
  store: Store
  appUrl: string
  log: Log
  /** Transport for courier calls: tests replace it */
  transport?: Pick<CourierCtx, 'fetch' | 'sleep'>
}) {
  const { adapter, store, log } = deps
  const transport = deps.transport ?? defaultCtxParts()

  async function config(shop: ShopLike): Promise<Config> {
    return { ...DEFAULT_CONFIG, ...((await shop.data.get<Partial<Config>>(CONFIG_KEY)) ?? {}) }
  }
  const saveConfig = (shop: ShopLike, cfg: Config) => shop.data.set(CONFIG_KEY, cfg)

  async function credentials(shop: ShopLike): Promise<Credentials | null> {
    const raw = await shop.data.getSecret(CREDS_KEY)
    if (!raw) return null
    try {
      return JSON.parse(raw) as Credentials
    } catch {
      return null
    }
  }

  async function ctxFor(shop: ShopLike, cfg?: Config) {
    const [c, creds] = [cfg ?? (await config(shop)), await credentials(shop)]
    if (!creds) throw new UserError(`Connect ${adapter.name} first`)
    const ctx: CourierCtx = { creds, mode: c.mode, storeId: c.storeId || undefined, ...transport }
    return { ctx, cfg: c }
  }

  /** Shown to the merchant: which credentials are set, never their values */
  async function connection(shop: ShopLike) {
    const creds = await credentials(shop)
    return {
      connected: Boolean(creds),
      set: Object.fromEntries(adapter.credentialFields.map((f) => [f.name, Boolean(creds?.[f.name])])),
    }
  }

  async function connect(shop: ShopLike, input: Credentials, mode: Mode) {
    const old = (await credentials(shop)) ?? {}
    const creds: Credentials = {}
    for (const f of adapter.credentialFields) {
      // A blank secret keeps the saved one; a blank plain field must be filled
      const value = (input[f.name] ?? '').trim() || (f.secret ? (old[f.name] ?? '') : '')
      if (!value && !f.optional) throw new UserError(`Enter ${f.label}`)
      creds[f.name] = value
    }
    const cfg = { ...(await config(shop)), mode }
    const ctx: CourierCtx = { creds, mode, ...transport }
    try {
      await adapter.connect(ctx)
    } catch (error) {
      throw new UserError(`${adapter.name} did not accept these credentials: ${scrub(message(error), Object.values(creds))}`)
    }
    await shop.data.setSecret(CREDS_KEY, JSON.stringify(creds))
    // A different account or mode has other stores: the old pickup store is not valid there
    if (cfg.mode !== (await config(shop)).mode || JSON.stringify(old) !== JSON.stringify(creds)) {
      cfg.storeId = ''
      cfg.storeName = ''
    }
    await saveConfig(shop, cfg)
  }

  async function disconnect(shop: ShopLike) {
    await shop.data.delete(CREDS_KEY)
    await saveConfig(shop, { ...(await config(shop)), storeId: '', storeName: '' })
  }

  async function updateSettings(shop: ShopLike, input: Partial<Config> & { storeId?: string }) {
    const cfg = await config(shop)
    if (input.mode === 'sandbox' || input.mode === 'live') {
      if (input.mode !== cfg.mode) {
        cfg.mode = input.mode
        cfg.storeId = ''
        cfg.storeName = ''
      }
    }
    if (typeof input.defaultWeightGrams === 'number') {
      if (!(input.defaultWeightGrams >= 50 && input.defaultWeightGrams <= 30_000)) {
        throw new UserError('The default weight is between 50 and 30000 grams')
      }
      cfg.defaultWeightGrams = Math.round(input.defaultWeightGrams)
    }
    if (typeof input.markPaidOnDelivery === 'boolean') cfg.markPaidOnDelivery = input.markPaidOnDelivery
    if (typeof input.acceptUnverified === 'boolean') cfg.acceptUnverified = input.acceptUnverified
    if (typeof input.referencePrefix === 'string') {
      if (!/^[A-Za-z0-9_-]{0,12}$/.test(input.referencePrefix)) throw new UserError('The reference prefix is letters, digits, - and _')
      cfg.referencePrefix = input.referencePrefix
    }
    if (typeof input.storeId === 'string' && input.storeId !== cfg.storeId) {
      if (input.storeId) {
        const { ctx } = await ctxFor(shop, cfg)
        const stores = await adapter.listStores(ctx)
        const store = stores.find((s) => s.id === input.storeId)
        if (!store) throw new UserError('That pickup store is not on your courier account')
        cfg.storeName = store.name
      } else cfg.storeName = ''
      cfg.storeId = input.storeId
    }
    await saveConfig(shop, cfg)
    return cfg
  }

  /** The secret the courier presents on its webhook calls (made for the merchant to paste, or the one the courier gave) */
  async function webhookSecret(shop: ShopLike): Promise<string | null> {
    if (adapter.webhookSecret === 'none') return null
    const have = await shop.data.getSecret(SECRET_KEY)
    if (have) return have
    if (adapter.webhookSecret === 'provided') return null
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url')
    await shop.data.setSecret(SECRET_KEY, secret)
    return secret
  }
  const setWebhookSecret = (shop: ShopLike, secret: string) => shop.data.setSecret(SECRET_KEY, secret.trim())

  const guard = (cfg: Config) => {
    if (adapter.requiresOptIn && !cfg.acceptUnverified) {
      throw new UserError(
        `${adapter.name}'s API is not publicly documented, so this integration is untested. Switch on "I understand it is untested" in the settings to book anyway.`,
      )
    }
  }

  async function fetchOrder(shop: ShopLike, orderId: string) {
    return shop.admin.get<OrderLike>(`/orders/${encodeURIComponent(orderId)}`)
  }

  async function prepare(shop: ShopLike, ctx: CourierCtx, cfg: Config, orderId: string): Promise<BookingInput> {
    const order = await fetchOrder(shop, orderId)
    let input: BookingInput
    try {
      input = buildBooking(order, cfg)
    } catch (error) {
      if (error instanceof BookingError) throw new UserError(error.message)
      throw error
    }
    const to = order.shippingAddress
    input.location = await adapter
      .locate(ctx, {
        city: input.recipient.city,
        zone: input.recipient.zone,
        zip: input.recipient.zip,
        text: [to?.address1, to?.address2, to?.city, to?.province].filter(Boolean).join(' '),
      })
      .catch((error) => {
        // A lookup that fails must not stop a booking the courier can still place from the address
        log.warn({ err: message(error), order: orderId }, 'location lookup failed')
        return {}
      })
    return input
  }

  async function saveBooked(shop: ShopLike, input: BookingInput, result: BookingResult) {
    const trackingUrl = result.trackingUrl ?? adapter.trackingUrl?.(result) ?? null
    await store.booked(shop as ShopContext, input.orderId, {
      consignmentId: result.consignmentId,
      trackingCode: result.trackingCode,
      trackingUrl,
      status: result.status,
      rawStatus: result.rawStatus,
      codAmount: input.codAmount,
      recipientName: input.recipient.name,
      recipientPhone: input.recipient.phone,
      recipientAddress: input.recipient.address,
      weightKg: input.weightKg,
    })
    return (await store.get(shop as ShopContext, input.orderId))!
  }

  /** Books one order. Throws UserError for what the merchant can fix. */
  async function book(shop: ShopLike, orderId: string) {
    const { ctx, cfg } = await ctxFor(shop)
    guard(cfg)
    const input = await prepare(shop, ctx, cfg, orderId)
    if (!(await store.claim(shop as ShopContext, orderId, input.orderNumber, input.reference))) {
      throw new UserError(`Order #${input.orderNumber} is already booked with ${adapter.name}`)
    }
    try {
      const result = await adapter.book(ctx, input)
      return await saveBooked(shop, input, result)
    } catch (error) {
      const text = scrub(message(error), Object.values(ctx.creds))
      await store.failed(shop as ShopContext, orderId, text)
      throw error instanceof CourierError || error instanceof UserError ? new UserError(text) : error
    }
  }

  /** Books many orders; each answers on its own, one failure never stops the rest */
  async function bookMany(shop: ShopLike, orderIds: string[]) {
    const { ctx, cfg } = await ctxFor(shop)
    guard(cfg)
    const ids = [...new Set(orderIds)].slice(0, 50)
    type Row = { orderId: string; ok: boolean; error?: string; consignmentId?: string }
    const out = new Map<string, Row>()
    const ready: BookingInput[] = []
    for (const orderId of ids) {
      try {
        const input = await prepare(shop, ctx, cfg, orderId)
        if (await store.claim(shop as ShopContext, orderId, input.orderNumber, input.reference)) ready.push(input)
        else out.set(orderId, { orderId, ok: false, error: 'Already booked' })
      } catch (error) {
        out.set(orderId, { orderId, ok: false, error: scrub(message(error), Object.values(ctx.creds)) })
      }
    }
    const finish = async (input: BookingInput, outcome: { ok: true; result: BookingResult } | { ok: false; error: string }) => {
      if (outcome.ok) {
        const saved = await saveBooked(shop, input, outcome.result)
        out.set(input.orderId, { orderId: input.orderId, ok: true, consignmentId: saved.consignmentId ?? undefined })
      } else {
        const text = scrub(outcome.error, Object.values(ctx.creds))
        await store.failed(shop as ShopContext, input.orderId, text)
        out.set(input.orderId, { orderId: input.orderId, ok: false, error: text })
      }
    }
    if (adapter.bookBulk && ready.length > 1) {
      let outcomes
      try {
        outcomes = await adapter.bookBulk(ctx, ready)
      } catch (error) {
        outcomes = ready.map(() => ({ ok: false as const, error: message(error) }))
      }
      for (const [i, input] of ready.entries()) {
        await finish(input, outcomes[i] ?? { ok: false, error: 'The courier gave no answer for this parcel' })
      }
    } else {
      for (const input of ready) {
        try {
          await finish(input, { ok: true, result: await adapter.book(ctx, input) })
        } catch (error) {
          await finish(input, { ok: false, error: message(error) })
        }
      }
    }
    return ids.map((id) => out.get(id)!)
  }

  /**
   * Cancels a parcel. With a courier API that can cancel it calls it; otherwise (or with `localOnly`, after the
   * merchant cancelled in the courier's portal) it only records the cancellation here.
   */
  async function cancel(shop: ShopLike, orderId: string, opts: { localOnly?: boolean; reason?: string } = {}) {
    const row = await store.get(shop as ShopContext, orderId)
    if (!row || row.state !== 'booked' || !row.consignmentId) throw new UserError('This order has no booked parcel')
    if (isTerminal(row.status)) throw new UserError(`The parcel is already ${STATUS_LABEL[row.status].toLowerCase()}`)
    if (row.status !== 'booked' && !opts.localOnly) {
      throw new UserError('The courier has already picked this parcel up: ask them to stop it, then mark it cancelled here')
    }
    if (!opts.localOnly) {
      if (!adapter.capabilities.cancel) {
        throw new UserError(
          `${adapter.name} has no cancel call in its API. Cancel the parcel in ${adapter.name}'s merchant portal, then use "Mark cancelled".`,
        )
      }
      const { ctx } = await ctxFor(shop)
      try {
        await adapter.cancel(ctx, row.consignmentId, opts.reason ?? 'Cancelled by the merchant')
      } catch (error) {
        throw new UserError(scrub(message(error), Object.values(ctx.creds)))
      }
    }
    await applyUpdate(shop, { consignmentId: row.consignmentId, status: 'cancelled', rawStatus: 'cancelled', message: opts.reason }, 'merchant')
  }

  // --- courier → order ---

  /** Publishes one event to the order. Throws when the order could not be updated (it is tried again later). */
  async function publish(shop: ShopLike, orderId: string, kind: FulfilmentEventKind, status: CourierStatus) {
    const row = await store.get(shop as ShopContext, orderId)
    if (!row) return
    const cfg = await config(shop)
    const tracking = row.trackingCode ?? row.consignmentId ?? undefined
    if (kind === 'shipped') {
      const order = await fetchOrder(shop, orderId)
      if (order.fulfillmentStatus !== 'fulfilled' && !order.cancelledAt) {
        await shop.admin.post(`/orders/${encodeURIComponent(orderId)}/fulfill`, {
          trackingNumber: tracking,
          trackingCompany: adapter.name,
          ...(row.trackingUrl && { trackingUrl: row.trackingUrl }),
        })
      }
    }
    if (kind === 'delivered' && cfg.markPaidOnDelivery && status === 'delivered') {
      const order = await fetchOrder(shop, orderId)
      if (order.financialStatus === 'pending' || order.financialStatus === 'authorized') {
        await shop.admin.post(`/orders/${encodeURIComponent(orderId)}/mark-as-paid`)
      }
    }
    // The order's custom fields, when the shop has defined them (Settings → Custom fields): a bonus, never a failure
    await shop.admin
      .patch(`/orders/${encodeURIComponent(orderId)}`, {
        customFields: { courier: adapter.name, courier_status: status, courier_tracking: tracking ?? '' },
      })
      .catch(() => undefined)
  }

  async function flush(shop: ShopLike, orderId: string) {
    const pending = await store.unapplied(shop, orderId)
    const order: FulfilmentEventKind[] = ['shipped', 'in_transit', 'delivered', 'returned', 'cancelled']
    for (const e of pending.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      try {
        await publish(shop, orderId, e.kind, e.status)
        await store.eventApplied(shop, orderId, e.kind)
      } catch (error) {
        log.warn({ err: message(error), orderId, kind: e.kind }, 'order update failed: will retry')
        return false
      }
    }
    return true
  }

  /** Applies one status update from the courier. Safe to call twice with the same update. */
  async function applyUpdate(shop: ShopLike, update: StatusUpdate, source: 'webhook' | 'poll' | 'merchant') {
    const row = await store.find(shop, { consignmentId: update.consignmentId, reference: update.reference })
    if (!row || row.state !== 'booked') return 'unknown' as const
    if (!canTransition(row.status, update.status)) {
      // A repeat or an out-of-order update: nothing to change, but an order update that failed before is retried
      await flush(shop, row.orderId)
      return 'ignored' as const
    }
    if (!(await store.advance(shop, row.orderId, row.status, update.status, update.rawStatus))) return 'ignored' as const
    for (const kind of eventsFor(update.status)) {
      await store.recordEvent(shop, row.orderId, {
        kind,
        status: update.status,
        rawStatus: update.rawStatus,
        message: update.message,
        source,
      })
    }
    await flush(shop, row.orderId)
    return 'applied' as const
  }

  /** The courier called: check it is really the courier, then apply. The response is what the courier gets back. */
  async function handleWebhook(token: string, request: { headers: Headers; rawBody: string }) {
    if (!adapter.webhook) return { status: 404, body: { error: 'This courier has no webhook' } }
    const owner = await store.shopByHook(token)
    if (!owner) return { status: 404, body: { error: 'Unknown' } }
    const secret = await (await getShop(owner)).data.getSecret(SECRET_KEY)
    if (!secret) return { status: 401, body: { error: 'No webhook secret is set' } }
    const check = adapter.webhook(request, secret)
    if (!check.ok) {
      log.warn({ reason: check.reason }, 'webhook rejected')
      return { status: 401, body: { error: 'Not accepted' } }
    }
    if (check.update) {
      const shop = await getShop(owner)
      const result = await applyUpdate(shop, check.update, 'webhook')
      log.info({ result, status: check.update.status }, 'webhook applied')
    }
    return { status: 200, body: { ok: true }, headers: check.respondHeaders }
  }

  // The app supplies how to reach a shop by its instance and id (shopnex.forShop)
  let getShop: (owner: { instance: string; shopId: string }) => Promise<ShopLike> = async () => {
    throw new Error('forShop is not set')
  }
  const useShops = (fn: typeof getShop) => void (getShop = fn)

  /** Polls the courier for parcels it may still change. The fallback for missed webhooks and couriers without one. */
  async function pollShop(shop: ShopLike) {
    const rows = await store.active(shop, 100)
    if (rows.length === 0) return 0
    const { ctx } = await ctxFor(shop)
    let changed = 0
    for (const row of rows) {
      if (!row.consignmentId) continue
      try {
        const update = await adapter.fetchStatus(ctx, row.consignmentId)
        if ((await applyUpdate(shop, { ...update, consignmentId: row.consignmentId }, 'poll')) === 'applied') changed++
      } catch (error) {
        log.warn({ err: scrub(message(error), Object.values(ctx.creds)), orderId: row.orderId }, 'status poll failed')
      }
    }
    return changed
  }

  async function pollAll() {
    for (const owner of await store.shopsWithActive()) {
      try {
        await pollShop(await getShop(owner))
      } catch (error) {
        log.warn({ err: message(error), shopId: owner.shopId }, 'poll skipped')
      }
    }
    // Order updates that failed earlier are retried here
    for (const o of await store.unappliedOrders()) {
      try {
        await flush(await getShop(o), o.orderId)
      } catch (error) {
        log.warn({ err: message(error), shopId: o.shopId }, 'retry skipped')
      }
    }
  }

  return {
    config,
    saveConfig,
    connection,
    connect,
    disconnect,
    updateSettings,
    ctxFor,
    webhookSecret,
    setWebhookSecret,
    book,
    bookMany,
    cancel,
    applyUpdate,
    handleWebhook,
    pollShop,
    pollAll,
    useShops,
    flush,
  }
}
