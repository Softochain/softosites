// Pathao Courier (Merchant API). UNVERIFIED: Pathao's own developer portal could not be reached; shapes come from
// copies of its documentation and client libraries (see docs/softochain/COURIERS.md).
import {
  CourierError,
  request,
  safeEqual,
  type BookingInput,
  type CourierAdapter,
  type CourierCtx,
  type CourierStatus,
  type LocationKind,
  type Place,
  type StatusUpdate,
} from '@shopnex/courier-kit'

export const BASES = {
  live: 'https://api-hermes.pathao.com',
  sandbox: 'https://courier-api-sandbox.pathao.com',
} as const

type Json = Record<string, any>

const base = (ctx: CourierCtx) => BASES[ctx.mode]
const api = (ctx: CourierCtx, path: string) => `${base(ctx)}/aladdin/api/v1${path}`

// Access tokens live about five days: cached per client and mode, refreshed a minute before they end
type Token = { access: string; refresh: string; expires: number }
const tokens = new Map<string, Token>()
export const clearTokens = () => tokens.clear()

async function issue(ctx: CourierCtx, grant: 'password' | 'refresh_token', refresh?: string): Promise<Token> {
  const c = ctx.creds
  const body = await request<Json>(ctx, api(ctx, '/issue-token'), {
    method: 'POST',
    body:
      grant === 'password'
        ? { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'password', username: c.username, password: c.password }
        : { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token', refresh_token: refresh },
  })
  if (!body?.access_token) throw new CourierError('Pathao did not issue a token: check the client id, secret, email and password')
  return {
    access: String(body.access_token),
    refresh: String(body.refresh_token ?? ''),
    expires: Date.now() + Math.max(60, Number(body.expires_in ?? 3600) - 60) * 1000,
  }
}

async function bearer(ctx: CourierCtx): Promise<Record<string, string>> {
  const key = `${ctx.mode}:${ctx.creds.clientId}:${ctx.creds.username}`
  let token = tokens.get(key)
  if (!token || token.expires <= Date.now()) {
    try {
      token = token?.refresh ? await issue(ctx, 'refresh_token', token.refresh) : await issue(ctx, 'password')
    } catch {
      token = await issue(ctx, 'password')
    }
    tokens.set(key, token)
  }
  return { authorization: `Bearer ${token.access}` }
}

/** One authenticated call; a 401 means the cached token went stale: one fresh login, one more try */
async function call<T = Json>(ctx: CourierCtx, path: string, options: Parameters<typeof request>[2] = {}) {
  try {
    return await request<T>(ctx, api(ctx, path), { ...options, headers: { ...options.headers, ...(await bearer(ctx)) } })
  } catch (error) {
    if (!(error instanceof CourierError) || error.status !== 401) throw error
    tokens.delete(`${ctx.mode}:${ctx.creds.clientId}:${ctx.creds.username}`)
    return request<T>(ctx, api(ctx, path), { ...options, headers: { ...options.headers, ...(await bearer(ctx)) } })
  }
}

const rows = (body: Json | null) => ((body?.data?.data ?? body?.data ?? []) as Json[])

/** Pathao's event / order_status_slug → the kit's status. The full slug list is not published: unknown ones stay "booked". */
export function mapStatus(raw: string): CourierStatus {
  const s = raw.toLowerCase().replace(/^order[.:_]/, '').replace(/[\s._]+/g, '-')
  if (s === 'delivered') return 'delivered'
  if (s === 'partial-delivery' || s === 'partial-delivered') return 'partial_delivered'
  if (s.includes('paid-return') || s === 'returned' || s === 'return') return 'returned'
  if (s.includes('return')) return 'returning'
  if (s === 'exchanged') return 'delivered'
  if (s.includes('pickup-cancelled') || s.includes('cancel')) return 'cancelled'
  if (s.includes('delivery-failed') || s.includes('pickup-failed')) return 'failed'
  if (s === 'on-hold' || s.includes('hold')) return 'on_hold'
  if (s.includes('assigned-for-delivery') || s.includes('out-for-delivery')) return 'out_for_delivery'
  if (s === 'picked' || s === 'pickup-complete') return 'picked_up'
  if (s.includes('transit') || s.includes('hub')) return 'in_transit'
  return 'booked'
}

const norm = (v: string) => v.toLowerCase().replace(/\s+(city|district|division)$/, '').trim()

export const pathao: CourierAdapter = {
  id: 'pathao',
  name: 'Pathao',
  verified: false,
  unverifiedNote:
    "Pathao's own developer portal could not be reached. Request fields come from copies of its documentation; cancelling and a label are not available from the API.",
  credentialFields: [
    { name: 'clientId', label: 'Client ID', help: 'Pathao merchant panel → Developer API' },
    { name: 'clientSecret', label: 'Client secret', secret: true },
    { name: 'username', label: 'Merchant email' },
    { name: 'password', label: 'Merchant password', secret: true },
  ],
  capabilities: { cancel: false, nativeBulk: false, webhook: true, locations: true, stores: true },
  // The integration secret is shown by Pathao when the webhook is added: the merchant pastes it here
  webhookSecret: 'provided',

  async connect(ctx) {
    const key = `${ctx.mode}:${ctx.creds.clientId}:${ctx.creds.username}`
    tokens.delete(key)
    tokens.set(key, await issue(ctx, 'password'))
  },

  async listStores(ctx): Promise<Place[]> {
    const body = await call(ctx, '/stores')
    return rows(body).map((s) => ({ id: String(s.store_id), name: String(s.store_name ?? s.store_id) }))
  },

  async listLocations(ctx, kind: LocationKind, parentId) {
    if (kind === 'city') {
      return rows(await call(ctx, '/city-list')).map((c) => ({ id: String(c.city_id), name: String(c.city_name) }))
    }
    if (!parentId) return []
    if (kind === 'zone') {
      return rows(await call(ctx, `/cities/${encodeURIComponent(parentId)}/zone-list`)).map((z) => ({ id: String(z.zone_id), name: String(z.zone_name) }))
    }
    return rows(await call(ctx, `/zones/${encodeURIComponent(parentId)}/area-list`)).map((a) => ({ id: String(a.area_id), name: String(a.area_name) }))
  },

  async locate(ctx, address) {
    // Pathao also parses a free-text address, so the ids are a bonus: a miss is not an error
    try {
      const cities = await this.listLocations(ctx, 'city')
      const city = cities.find((c) => norm(c.name) === norm(address.city))
      if (!city) return {}
      const zones = await this.listLocations(ctx, 'zone', city.id)
      const hay = `${address.zone} ${address.text}`.toLowerCase()
      const zone = zones.find((z) => norm(z.name) === norm(address.zone)) ?? zones.find((z) => z.name.length > 3 && hay.includes(z.name.toLowerCase()))
      if (!zone) return { cityId: city.id }
      const areas = await this.listLocations(ctx, 'area', zone.id)
      const area = areas.find((a) => a.name.length > 3 && hay.includes(a.name.toLowerCase()))
      return { cityId: city.id, zoneId: zone.id, ...(area && { areaId: area.id, areaName: area.name }) }
    } catch {
      return {}
    }
  },

  async book(ctx, input: BookingInput) {
    if (!ctx.storeId) throw new CourierError('Pick a Pathao pickup store in the settings first')
    const loc = input.location
    const body = await call(ctx, '/orders', {
      method: 'POST',
      body: {
        store_id: Number(ctx.storeId),
        merchant_order_id: input.reference,
        recipient_name: input.recipient.name.padEnd(3, ' ').slice(0, 100),
        recipient_phone: input.recipient.phone,
        recipient_address: input.recipient.address.padEnd(10, ' ').slice(0, 220),
        ...(loc.cityId && { recipient_city: Number(loc.cityId) }),
        ...(loc.zoneId && { recipient_zone: Number(loc.zoneId) }),
        ...(loc.areaId && { recipient_area: Number(loc.areaId) }),
        delivery_type: 48,
        item_type: 2,
        special_instruction: input.note || undefined,
        item_quantity: Math.max(1, input.itemCount),
        item_weight: Math.min(10, Math.max(0.5, Math.round(input.weightKg * 10) / 10)),
        item_description: input.description || undefined,
        amount_to_collect: Math.max(0, Math.round(input.codAmount)),
      },
    })
    const d = (body?.data ?? {}) as Json
    if (!d.consignment_id) throw new CourierError('Pathao did not return a consignment id')
    return {
      consignmentId: String(d.consignment_id),
      deliveryFee: d.delivery_fee === undefined ? undefined : Number(d.delivery_fee),
      status: 'booked' as const,
      rawStatus: d.order_status ? String(d.order_status) : undefined,
    }
  },

  async cancel() {
    // No cancel call is published: the merchant cancels in the Pathao panel, then marks it here
    throw new CourierError('Pathao has no cancel API: cancel in the Pathao panel')
  },

  async fetchStatus(ctx, consignmentId): Promise<StatusUpdate> {
    const body = await call(ctx, `/orders/${encodeURIComponent(consignmentId)}/info`)
    const d = (body?.data ?? {}) as Json
    const raw = String(d.order_status_slug ?? d.order_status ?? '')
    if (!raw) throw new CourierError('Pathao returned no status')
    return { consignmentId, reference: d.merchant_order_id ? String(d.merchant_order_id) : undefined, status: mapStatus(raw), rawStatus: raw, at: d.updated_at ? String(d.updated_at) : undefined }
  },

  webhook({ headers: h, rawBody }, secret) {
    const given = h.get('x-pathao-signature') ?? ''
    if (!secret || !given || !safeEqual(given, secret)) return { ok: false, reason: 'Bad webhook signature' }
    // Pathao wants its integration secret echoed back in this header on every answer
    const respondHeaders = { 'X-Pathao-Merchant-Webhook-Integration-Secret': secret }
    let data: Json
    try {
      data = JSON.parse(rawBody) as Json
    } catch {
      return { ok: false, reason: 'Not JSON' }
    }
    const event = String(data.event ?? '')
    if (!event.startsWith('order.') || !data.consignment_id) return { ok: true, respondHeaders, update: null }
    // order.created / order.updated carry no status of their own
    if (event === 'order.created' || event === 'order.updated' || event === 'order.paid') return { ok: true, respondHeaders, update: null }
    return {
      ok: true,
      respondHeaders,
      update: {
        consignmentId: String(data.consignment_id),
        reference: data.merchant_order_id ? String(data.merchant_order_id) : undefined,
        status: mapStatus(event),
        rawStatus: event,
        message: data.reason ? String(data.reason) : undefined,
        at: data.updated_at ? String(data.updated_at) : data.timestamp ? String(data.timestamp) : undefined,
      },
    }
  },
}
