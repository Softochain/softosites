// The tracked events, platform-neutral, and how each platform names and shapes them. One contract with the browser bus
// (docs/softochain/TRACKING-EVENTS.md): the browser pixel and the server send the same event_id, so Meta and TikTok
// keep one of the two, and GA4 deduplicates purchases by transaction_id.
import { hashEmail, hashPhone, sha256 } from './hash'

export const EVENT_NAMES = ['PageView', 'ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase', 'Lead'] as const
export type EventName = (typeof EVENT_NAMES)[number]
/** Events the browser may ask the server to send. PageView is browser-only (volume); Purchase comes from the order itself */
export const BEACON_EVENTS = ['ViewContent', 'AddToCart', 'InitiateCheckout', 'Lead'] as const satisfies readonly EventName[]
export const EVENT_ID = /^[A-Za-z0-9_.:-]{6,100}$/

export const META_NAMES: Record<EventName, string> = {
  PageView: 'PageView',
  ViewContent: 'ViewContent',
  AddToCart: 'AddToCart',
  InitiateCheckout: 'InitiateCheckout',
  Purchase: 'Purchase',
  Lead: 'Lead',
}
export const TIKTOK_NAMES: Record<EventName, string> = {
  PageView: 'Pageview',
  ViewContent: 'ViewContent',
  AddToCart: 'AddToCart',
  InitiateCheckout: 'InitiateCheckout',
  Purchase: 'CompletePayment',
  Lead: 'SubmitForm',
}
export const GA4_NAMES: Record<EventName, string> = {
  PageView: 'page_view',
  ViewContent: 'view_item',
  AddToCart: 'add_to_cart',
  InitiateCheckout: 'begin_checkout',
  Purchase: 'purchase',
  Lead: 'generate_lead',
}
/** GA4 has no event_id deduplication: the server only sends what GA4 deduplicates itself (purchase, by transaction_id) */
export const GA4_SERVER_EVENTS: readonly EventName[] = ['Purchase']

export type Item = { id: string; name?: string; price?: number; quantity: number; variant?: string }

/** What the server stores in the outbox: no plain email or phone, only their hashes */
export type TrackedEvent = {
  name: EventName
  eventId: string
  /** Unix seconds */
  time: number
  url?: string
  value?: number
  currency?: string
  items?: Item[]
  orderId?: string
  user: {
    em?: string
    ph?: string
    /** sha256 of the shop's customer id */
    externalId?: string
    fbp?: string
    fbc?: string
    ttclid?: string
    ttp?: string
    gaClientId?: string
    ip?: string
    userAgent?: string
  }
  /** Used to find the browser identifiers when the event is sent (the order's cart) */
  orderRef?: string
}

/** The same id on both sides: `order_<order id>` for a purchase, so a pixel and the server never count it twice */
export const purchaseEventId = (orderId: string) => `order_${orderId}`

export function hashedUser(input: { email?: string | null; phone?: string | null; customerId?: string | null }, countryCode = '') {
  const user: TrackedEvent['user'] = {}
  const em = hashEmail(input.email)
  const ph = hashPhone(input.phone, countryCode)
  if (em) user.em = em
  if (ph) user.ph = ph
  if (input.customerId) user.externalId = sha256(input.customerId)
  return user
}

const round = (n: number) => Math.round(n * 100) / 100

// ── Meta Conversions API ────────────────────────────────────────────────────────────────────────────────────────────
export function metaBody(event: TrackedEvent, opts: { testEventCode?: string }) {
  const u = event.user
  const user_data: Record<string, unknown> = {}
  if (u.em) user_data.em = [u.em]
  if (u.ph) user_data.ph = [u.ph]
  if (u.externalId) user_data.external_id = [u.externalId]
  if (u.fbp) user_data.fbp = u.fbp
  if (u.fbc) user_data.fbc = u.fbc
  if (u.ip) user_data.client_ip_address = u.ip
  if (u.userAgent) user_data.client_user_agent = u.userAgent
  const custom_data: Record<string, unknown> = {}
  if (event.value !== undefined) custom_data.value = round(event.value)
  if (event.currency) custom_data.currency = event.currency
  if (event.items?.length) {
    custom_data.content_type = 'product'
    custom_data.content_ids = event.items.map((i) => i.id)
    custom_data.contents = event.items.map((i) => ({ id: i.id, quantity: i.quantity, ...(i.price !== undefined && { item_price: round(i.price) }) }))
    custom_data.num_items = event.items.reduce((n, i) => n + i.quantity, 0)
  }
  if (event.orderId) custom_data.order_id = event.orderId
  return {
    data: [
      {
        event_name: META_NAMES[event.name],
        event_time: event.time,
        event_id: event.eventId,
        action_source: 'website',
        ...(event.url && { event_source_url: event.url }),
        user_data,
        ...(Object.keys(custom_data).length && { custom_data }),
      },
    ],
    ...(opts.testEventCode && { test_event_code: opts.testEventCode }),
  }
}

// ── TikTok Events API 1.3 ───────────────────────────────────────────────────────────────────────────────────────────
export function tiktokBody(event: TrackedEvent, opts: { pixelId: string; testEventCode?: string }) {
  const u = event.user
  const user: Record<string, unknown> = {}
  if (u.em) user.email = u.em
  if (u.ph) user.phone = u.ph
  if (u.externalId) user.external_id = u.externalId
  if (u.ttclid) user.ttclid = u.ttclid
  if (u.ttp) user.ttp = u.ttp
  if (u.ip) user.ip = u.ip
  if (u.userAgent) user.user_agent = u.userAgent
  const properties: Record<string, unknown> = {}
  if (event.value !== undefined) properties.value = round(event.value)
  if (event.currency) properties.currency = event.currency
  if (event.items?.length) {
    properties.content_type = 'product'
    properties.contents = event.items.map((i) => ({
      content_id: i.id,
      quantity: i.quantity,
      ...(i.name && { content_name: i.name }),
      ...(i.price !== undefined && { price: round(i.price) }),
    }))
  }
  if (event.orderId) properties.order_id = event.orderId
  return {
    event_source: 'web',
    event_source_id: opts.pixelId,
    ...(opts.testEventCode && { test_event_code: opts.testEventCode }),
    data: [
      {
        event: TIKTOK_NAMES[event.name],
        event_time: event.time,
        event_id: event.eventId,
        user,
        ...(Object.keys(properties).length && { properties }),
        ...(event.url && { page: { url: event.url } }),
      },
    ],
  }
}

// ── GA4 Measurement Protocol ────────────────────────────────────────────────────────────────────────────────────────
/** GA's client id from the _ga cookie ("GA1.1.123.456" → "123.456"), or a stable one made from the event */
export function gaClientId(event: TrackedEvent) {
  const fromCookie = /^GA\d\.\d\.(\d+\.\d+)$/.exec(event.user.gaClientId ?? '')?.[1] ?? (/^\d+\.\d+$/.test(event.user.gaClientId ?? '') ? event.user.gaClientId : undefined)
  if (fromCookie) return fromCookie
  const h = sha256(event.orderRef ?? event.eventId)
  return `${parseInt(h.slice(0, 8), 16)}.${event.time}`
}

export function ga4Body(event: TrackedEvent) {
  const params: Record<string, unknown> = { engagement_time_msec: 1 }
  if (event.value !== undefined) params.value = round(event.value)
  if (event.currency) params.currency = event.currency
  if (event.orderId) params.transaction_id = event.orderId
  if (event.url) params.page_location = event.url
  if (event.items?.length) {
    params.items = event.items.map((i) => ({
      item_id: i.id,
      ...(i.name && { item_name: i.name }),
      ...(i.variant && { item_variant: i.variant }),
      ...(i.price !== undefined && { price: round(i.price) }),
      quantity: i.quantity,
    }))
  }
  return {
    client_id: gaClientId(event),
    ...(event.user.externalId && { user_id: event.user.externalId }),
    timestamp_micros: event.time * 1_000_000,
    events: [{ name: GA4_NAMES[event.name], params }],
  }
}
