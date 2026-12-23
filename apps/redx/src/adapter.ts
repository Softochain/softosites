// RedX. UNVERIFIED: request shapes come from the ShopUp OpenAPI mirror and public client packages; response shapes,
// the cancel method and the webhook are unconfirmed (see docs/softochain/COURIERS.md).
import {
  CourierError,
  request,
  safeEqual,
  type BookingInput,
  type CourierAdapter,
  type CourierCtx,
  type CourierStatus,
  type Place,
  type StatusUpdate,
} from '@shopnex/courier-kit'

export const BASES = {
  live: 'https://openapi.redx.com.bd/v1.0.0-beta',
  sandbox: 'https://sandbox.redx.com.bd/v1.0.0-beta',
} as const

type Json = Record<string, any>

const base = (ctx: CourierCtx) => BASES[ctx.mode]
const headers = (ctx: CourierCtx) => ({ 'API-ACCESS-TOKEN': `Bearer ${(ctx.creds.token ?? '').replace(/^Bearer\s+/i, '')}` })

/** RedX's published status list is not available: this maps by the words RedX uses in its tracking messages */
export function mapStatus(raw: string): CourierStatus {
  const s = raw.toLowerCase().replace(/[\s-]+/g, '_')
  if (s.includes('partial')) return 'partial_delivered'
  if (s.includes('cancel')) return 'cancelled'
  if (s.includes('return')) return s.includes('received') || s.includes('returned') ? 'returned' : 'returning'
  if (s.includes('deliver')) return s.includes('out_for') || s.includes('assigned') || s.includes('on_the_way') ? 'out_for_delivery' : s.includes('fail') ? 'failed' : 'delivered'
  if (s.includes('hold')) return 'on_hold'
  if (s.includes('pickup') || s.includes('picked')) return s.includes('pending') || s.includes('request') ? 'booked' : 'picked_up'
  if (s.includes('transit') || s.includes('hub') || s.includes('sorting')) return 'in_transit'
  return 'booked'
}

/** RedX wants its own delivery area (id + name): the area whose name appears in the address, else the city/zone name */
export function pickArea(areas: { id: number; name: string; zone?: string }[], address: { city: string; zone: string; text: string }) {
  const hay = `${address.text} ${address.zone} ${address.city}`.toLowerCase()
  const norm = (v: string) => v.toLowerCase().trim()
  const zoneHit = areas.find((a) => norm(a.name) === norm(address.zone))
  if (zoneHit) return zoneHit
  const hits = areas.filter((a) => a.name.length > 2 && hay.includes(norm(a.name)))
  hits.sort((a, b) => b.name.length - a.name.length)
  return hits[0] ?? areas.find((a) => norm(a.name) === norm(address.city))
}

async function areas(ctx: CourierCtx) {
  const body = await request<Json>(ctx, `${base(ctx)}/areas`, { headers: headers(ctx) })
  const list = (body?.areas ?? body?.data ?? []) as Json[]
  return list.map((a) => ({ id: Number(a.id), name: String(a.name), zone: a.division_name ? String(a.division_name) : undefined }))
}

export const redx: CourierAdapter = {
  id: 'redx',
  name: 'RedX',
  verified: false,
  unverifiedNote:
    "RedX's own developer page could not be read. Request fields come from a published OpenAPI mirror; the response shape, the cancel call and the webhook are unconfirmed.",
  credentialFields: [
    { name: 'token', label: 'API access token', secret: true, help: 'RedX merchant panel → API (a long JWT)' },
  ],
  capabilities: { cancel: true, nativeBulk: false, webhook: true, locations: true, stores: true },
  webhookSecret: 'generated',

  async connect(ctx) {
    await request(ctx, `${base(ctx)}/pickup/stores`, { headers: headers(ctx) })
  },

  async listStores(ctx): Promise<Place[]> {
    const body = await request<Json>(ctx, `${base(ctx)}/pickup/stores`, { headers: headers(ctx) })
    const list = (body?.pickup_stores ?? body?.data ?? []) as Json[]
    return list.map((s) => ({ id: String(s.id), name: String(s.name ?? s.id) }))
  },

  async listLocations(ctx, kind) {
    if (kind !== 'area') return []
    return (await areas(ctx)).map((a) => ({ id: String(a.id), name: a.name }))
  },

  async locate(ctx, address) {
    const found = pickArea(await areas(ctx), address)
    return found ? { areaId: String(found.id), areaName: found.name } : {}
  },

  async book(ctx, input: BookingInput) {
    if (!input.location.areaId || !input.location.areaName) {
      throw new CourierError('RedX needs a delivery area: no RedX area matches this address')
    }
    const body = await request<Json>(ctx, `${base(ctx)}/parcel`, {
      method: 'POST',
      headers: headers(ctx),
      body: {
        customer_name: input.recipient.name,
        customer_phone: input.recipient.phone,
        delivery_area: input.location.areaName,
        delivery_area_id: Number(input.location.areaId),
        customer_address: input.recipient.address,
        merchant_invoice_id: input.reference,
        cash_collection_amount: String(input.codAmount),
        parcel_weight: Math.max(1, Math.round(input.weightKg * 1000)), // RedX counts grams
        instruction: input.note || undefined,
        value: Math.max(0, Math.round(input.valueAmount)),
        pickup_store_id: ctx.storeId ? Number(ctx.storeId) : undefined,
        parcel_details_json: [{ name: input.description.slice(0, 100) || 'Order', category: 'general', value: Math.max(0, Math.round(input.valueAmount)) }],
      },
    })
    const id = body?.tracking_id ?? body?.trackingId ?? body?.tracking_number
    if (!id) throw new CourierError('RedX did not return a tracking id')
    return { consignmentId: String(id), trackingCode: String(id), status: 'booked' as const, rawStatus: 'booked' }
  },

  async cancel(ctx, consignmentId, reason) {
    await request(ctx, `${base(ctx)}/parcels`, {
      method: 'PATCH',
      headers: headers(ctx),
      body: {
        entity_type: 'parcel-tracking-id',
        entity_id: consignmentId,
        update_details: { property_name: 'status', new_value: 'cancelled', reason: reason || 'Cancelled by merchant' },
      },
    })
  },

  async fetchStatus(ctx, consignmentId): Promise<StatusUpdate> {
    const body = await request<Json>(ctx, `${base(ctx)}/parcel/track/${encodeURIComponent(consignmentId)}`, { headers: headers(ctx) })
    const steps = (body?.tracking ?? body?.data ?? []) as Json[]
    const last = steps.at(-1) ?? steps[0]
    const raw = String(last?.message_en ?? last?.status ?? body?.status ?? '')
    if (!raw) throw new CourierError('RedX returned no status')
    return { consignmentId, status: mapStatus(raw), rawStatus: raw, message: raw }
  },

  webhook({ headers: h, rawBody }, secret) {
    const given = h.get('x-redx-webhook-secret') ?? ''
    if (!secret || !given || !safeEqual(given, secret)) return { ok: false, reason: 'Bad webhook secret' }
    let data: Json
    try {
      data = JSON.parse(rawBody) as Json
    } catch {
      return { ok: false, reason: 'Not JSON' }
    }
    const raw = String(data.status ?? data.message_en ?? '')
    if (!raw || !data.tracking_number) return { ok: true, update: null }
    return {
      ok: true,
      update: {
        consignmentId: String(data.tracking_number),
        reference: data.invoice_number ? String(data.invoice_number) : undefined,
        status: mapStatus(String(data.message_en && !data.status ? data.message_en : raw)),
        rawStatus: raw,
        message: data.message_en ? String(data.message_en) : undefined,
        at: data.timestamp ? String(data.timestamp) : undefined,
      },
    }
  },
}
