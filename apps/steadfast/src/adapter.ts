// Steadfast Courier. UNVERIFIED: shapes come from third-party sources (the Laravel/WordPress/Python client libraries),
// not from Steadfast's own current documentation (see docs/softochain/COURIERS.md).
import {
  CourierError,
  request,
  safeEqual,
  type BookingInput,
  type BookingResult,
  type BulkBookingOutcome,
  type CourierAdapter,
  type CourierCtx,
  type CourierStatus,
  type StatusUpdate,
} from '@shopnex/courier-kit'

// Steadfast has one API host: there is no separate sandbox. "Sandbox" mode only labels the shop's setup.
export const BASE = 'https://portal.packzy.com/api/v1'

type Json = Record<string, any>

const headers = (ctx: CourierCtx) => ({ 'Api-Key': ctx.creds.apiKey ?? '', 'Secret-Key': ctx.creds.secretKey ?? '' })

/** Steadfast's delivery_status → the kit's status. "proccessing" is Steadfast's own spelling. */
export function mapStatus(raw: string): CourierStatus {
  const s = raw.toLowerCase()
  if (s === 'delivered' || s === 'delivered_approval_pending') return 'delivered'
  if (s === 'partial_delivered' || s === 'partial_delivered_approval_pending') return 'partial_delivered'
  if (s === 'cancelled' || s === 'cancelled_approval_pending') return 'cancelled'
  if (s.includes('return')) return s.endsWith('_received') ? 'returned' : 'returning'
  if (s === 'hold') return 'on_hold'
  if (s === 'exceptional') return 'failed'
  if (s === 'in_review' || s === 'pending') return 'booked'
  return 'booked'
}

const consignmentOf = (body: Json) => {
  const c = body?.consignment as Json | undefined
  if (!c?.consignment_id) throw new CourierError(`Steadfast did not return a consignment (${body?.message ?? 'no message'})`)
  return c
}

function payload(input: BookingInput) {
  return {
    invoice: input.reference,
    recipient_name: input.recipient.name.slice(0, 100),
    recipient_phone: input.recipient.phone,
    recipient_address: input.recipient.address.slice(0, 250),
    cod_amount: input.codAmount,
    note: input.note.slice(0, 250) || undefined,
    item_description: input.description.slice(0, 250) || undefined,
  }
}

const toResult = (c: Json): BookingResult => ({
  consignmentId: String(c.consignment_id),
  trackingCode: c.tracking_code ? String(c.tracking_code) : undefined,
  status: mapStatus(String(c.status ?? 'in_review')),
  rawStatus: c.status ? String(c.status) : undefined,
})

export const steadfast: CourierAdapter = {
  id: 'steadfast',
  name: 'Steadfast',
  verified: false,
  unverifiedNote:
    "Steadfast's own API documentation could not be reached. Field names and statuses come from the public client libraries; the first booking in sandbox mode is the real test.",
  credentialFields: [
    { name: 'apiKey', label: 'API key', secret: true, help: 'Steadfast merchant panel → API' },
    { name: 'secretKey', label: 'Secret key', secret: true },
  ],
  capabilities: { cancel: false, nativeBulk: true, webhook: true, locations: false, stores: false },
  // The merchant chooses a token in the Steadfast panel; we generate one for them to paste there
  webhookSecret: 'generated',

  async connect(ctx) {
    const body = await request<Json>(ctx, `${BASE}/get_balance`, { headers: headers(ctx) })
    if (!body || (body.status !== undefined && Number(body.status) !== 200)) {
      throw new CourierError('Steadfast rejected the keys')
    }
  },
  async listStores() {
    return []
  },
  async listLocations() {
    return []
  },
  async locate() {
    return {}
  },

  async book(ctx, input) {
    const body = await request<Json>(ctx, `${BASE}/create_order`, {
      method: 'POST',
      headers: headers(ctx),
      body: payload(input),
    })
    return toResult(consignmentOf(body))
  },

  async bookBulk(ctx, inputs): Promise<BulkBookingOutcome[]> {
    const body = await request<Json>(ctx, `${BASE}/create_order/bulk-order`, {
      method: 'POST',
      headers: headers(ctx),
      body: inputs.map(payload),
    })
    const rows = (Array.isArray(body) ? body : (body?.data ?? [])) as Json[]
    const byInvoice = new Map(rows.map((r) => [String(r.invoice ?? ''), r]))
    return inputs.map((input) => {
      const row = byInvoice.get(input.reference)
      if (!row) return { ok: false, error: 'Steadfast did not answer for this parcel' }
      if (String(row.status).toLowerCase() !== 'success' || !row.consignment_id) {
        return { ok: false, error: String(row.error ?? row.message ?? 'Steadfast refused this parcel') }
      }
      return { ok: true, result: toResult(row) }
    })
  },

  async cancel() {
    // No cancel call is published for Steadfast: the merchant cancels in the panel, then marks it here
    throw new CourierError('Steadfast has no cancel API: cancel in the Steadfast panel')
  },

  async fetchStatus(ctx, consignmentId): Promise<StatusUpdate> {
    const body = await request<Json>(ctx, `${BASE}/status_by_cid/${encodeURIComponent(consignmentId)}`, {
      headers: headers(ctx),
    })
    const raw = String(body?.delivery_status ?? '')
    if (!raw) throw new CourierError('Steadfast returned no status')
    return { consignmentId, status: mapStatus(raw), rawStatus: raw }
  },

  webhook({ headers: h, rawBody }, secret) {
    const auth = h.get('authorization') ?? ''
    const token = auth.replace(/^Bearer\s+/i, '')
    if (!secret || !token || !safeEqual(token, secret)) return { ok: false, reason: 'Bad webhook token' }
    let data: Json
    try {
      data = JSON.parse(rawBody) as Json
    } catch {
      return { ok: false, reason: 'Not JSON' }
    }
    // Steadfast also sends non-status notifications (e.g. tracking updates); only a status carries a consignment
    const raw = data.status ? String(data.status) : ''
    if (!raw || (!data.consignment_id && !data.invoice)) return { ok: true, update: null }
    return {
      ok: true,
      update: {
        consignmentId: data.consignment_id ? String(data.consignment_id) : undefined,
        reference: data.invoice ? String(data.invoice) : undefined,
        status: mapStatus(raw),
        rawStatus: raw,
        message: data.tracking_message ? String(data.tracking_message) : undefined,
        at: data.updated_at ? String(data.updated_at) : undefined,
      },
    }
  },
}
