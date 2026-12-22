// Paperfly. UNVERIFIED AND UNDOCUMENTED: no public API documentation was found. This adapter is a clearly marked
// stub behind the courier interface: it talks to a base URL the merchant (or Paperfly's integration team) provides,
// using the field names Paperfly's own onboarding sends. Booking stays off until the merchant switches it on knowingly.
// See docs/softochain/COURIERS.md.
import {
  CourierError,
  request,
  type BookingInput,
  type CourierAdapter,
  type CourierCtx,
  type CourierStatus,
  type StatusUpdate,
} from '@shopnex/courier-kit'

type Json = Record<string, any>

const base = (ctx: CourierCtx) => (ctx.creds.baseUrl ?? '').replace(/\/$/, '')
const auth = (ctx: CourierCtx) => ({
  authorization: `Basic ${Buffer.from(`${ctx.creds.username ?? ''}:${ctx.creds.password ?? ''}`).toString('base64')}`,
  paperflykey: ctx.creds.apiKey ?? '',
})

function checkBase(ctx: CourierCtx) {
  let url: URL
  try {
    url = new URL(base(ctx))
  } catch {
    throw new CourierError('Enter the API base URL Paperfly gave you')
  }
  if (url.protocol !== 'https:') throw new CourierError('The Paperfly API address must use https')
}

export function mapStatus(raw: string): CourierStatus {
  const s = raw.toLowerCase()
  if (s.includes('partial')) return 'partial_delivered'
  if (s.includes('cancel')) return 'cancelled'
  if (s.includes('return')) return s.includes('received') || s.includes('returned') ? 'returned' : 'returning'
  if (s.includes('deliver')) return s.includes('out for') || s.includes('assigned') ? 'out_for_delivery' : 'delivered'
  if (s.includes('hold')) return 'on_hold'
  if (s.includes('picked')) return 'picked_up'
  if (s.includes('transit') || s.includes('hub')) return 'in_transit'
  return 'booked'
}

export const paperfly: CourierAdapter = {
  id: 'paperfly',
  name: 'Paperfly',
  verified: false,
  requiresOptIn: true,
  unverifiedNote:
    'Paperfly publishes no API documentation. You need the API address and details from Paperfly (support@paperfly.com.bd). Booking stays off until you accept that this connection is untested.',
  credentialFields: [
    { name: 'baseUrl', label: 'API base URL', placeholder: 'https://…', help: 'Given to you by Paperfly' },
    { name: 'username', label: 'Merchant username' },
    { name: 'password', label: 'Merchant password', secret: true },
    { name: 'apiKey', label: 'API key', secret: true, optional: true },
    { name: 'merchantCode', label: 'Merchant code', optional: true },
  ],
  capabilities: { cancel: false, nativeBulk: false, webhook: false, locations: false, stores: false },
  webhookSecret: 'none',

  async connect(ctx) {
    checkBase(ctx)
    await request(ctx, `${base(ctx)}/`, { headers: auth(ctx), retries: 0 })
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

  async book(ctx, input: BookingInput) {
    checkBase(ctx)
    const body = await request<Json>(ctx, `${base(ctx)}/order`, {
      method: 'POST',
      headers: auth(ctx),
      body: {
        merchantCode: ctx.creds.merchantCode,
        merOrderRef: input.reference,
        custname: input.recipient.name,
        custaddress: input.recipient.address,
        customerThana: input.recipient.zone,
        customerDistrict: input.recipient.city,
        custphone: input.recipient.phone,
        productSizeWeight: input.weightKg <= 1 ? 'standard' : 'large',
        packagePrice: String(input.codAmount),
        maxWeight: String(input.weightKg),
        productBrief: input.description,
        deliveryOption: 'regular',
      },
    })
    const id = body?.tracking_number ?? body?.trackingNumber ?? body?.consignment_id
    if (!id) throw new CourierError('Paperfly did not return a tracking number')
    return { consignmentId: String(id), trackingCode: String(id), status: 'booked' as const }
  },

  async cancel() {
    throw new CourierError('Paperfly has no cancel API here: cancel with Paperfly directly')
  },

  async fetchStatus(ctx, consignmentId): Promise<StatusUpdate> {
    checkBase(ctx)
    const body = await request<Json>(ctx, `${base(ctx)}/track/${encodeURIComponent(consignmentId)}`, { headers: auth(ctx) })
    const raw = String(body?.status ?? body?.Status ?? '')
    if (!raw) throw new CourierError('Paperfly returned no status')
    return { consignmentId, status: mapStatus(raw), rawStatus: raw }
  },

}
