// The one-step order form on a landing page: name, phone, address, the chosen variants. It places a real order through the
// shop's own cart and checkout (stock, prices, shipping, payment methods and order numbers all work as in the shop), then
// records which page and which ad click it came from. Many buyers in Bangladesh give no email: their order gets a
// placeholder address on the reserved .invalid domain, which no email is sent to.
import { and, eq } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { cartService, checkoutService } from '@shopnex/cart'
import { orders } from '@shopnex/orders/schema'
import { LandingError } from './landing.errors'
import { landingOrders, type LandingAttribution, type LandingPage } from './landing.schema'
import { landingOrderInput, type LandingOrderInput } from './landing.contract'
import { buildView, type LandingView } from './landing'

/** Bangladeshi mobile numbers: 01XXXXXXXXX, with or without +88 */
const BD_MOBILE = /^(?:\+?88)?(01[3-9]\d{8})$/

export function normalizePhone(raw: string, country: string): string | null {
  const compact = raw.replace(/[\s()-]/g, '')
  if (country === 'BD') {
    const m = BD_MOBILE.exec(compact)
    return m ? m[1]! : null
  }
  return /^\+?\d{6,15}$/.test(compact) ? compact : null
}

/** The address a phone-only buyer is filed under: stable, so their orders group under one customer */
export const placeholderEmail = (phone: string) => `p${phone.replace(/\D/g, '')}@phone.invalid`

// A few cities and districts for the address's city field (the form asks for one address line, as buyers here expect)
function cityOf(address: string) {
  const parts = address
    .split(/[,،\n]/)
    .map((p) => p.trim())
    .filter(Boolean)
  return (parts.length > 1 ? parts[parts.length - 1]! : address).slice(0, 120)
}

/** The page's variants that may be ordered, and checks for the bundle (every product, once) */
export function checkLines(view: LandingView, lines: { variantId: string; quantity: number }[]) {
  const owner = new Map<string, string>()
  for (const p of view.products) for (const v of p.variants) if (v.available) owner.set(v.id, p.id)
  const merged = new Map<string, number>()
  for (const l of lines) {
    if (!owner.has(l.variantId)) {
      throw new LandingError('INVALID_LINES', 'A chosen product is not available on this page')
    }
    merged.set(l.variantId, Math.min(50, (merged.get(l.variantId) ?? 0) + l.quantity))
  }
  if (view.page.template === 'bundle') {
    const chosen = new Set([...merged.keys()].map((id) => owner.get(id)))
    if (view.products.some((p) => !chosen.has(p.id))) {
      throw new LandingError('INVALID_LINES', 'The combo needs every product in it')
    }
  }
  return [...merged].map(([variantId, quantity]) => ({ variantId, quantity }))
}

export interface PlacedLandingOrder {
  orderId: string
  orderNumber: number
  totalCents: number
  currency: string
  /** Where to pay, for an online payment method; null for cash on delivery and other manual methods */
  paymentUrl: string | null
  paymentError: string | null
  eventId: string | null
  /** For the Purchase event: what was bought */
  items: { variantId: string; productId: string; title: string; quantity: number; priceCents: number }[]
}

export async function place(
  page: LandingPage,
  channelId: string,
  raw: LandingOrderInput,
  ctx: { visitorIp: string | null; returnUrl: (cartToken: string) => string },
  conn: Conn,
): Promise<PlacedLandingOrder> {
  const input = landingOrderInput.parse(raw)
  const view = await buildView(page, conn)
  const settings = view.document.settings
  const orderSection = view.document.sections.find((s) => s.type === 'order')
  const preorder = orderSection?.type === 'order' && orderSection.mode === 'preorder'

  const phone = normalizePhone(input.phone, settings.country)
  if (!phone) {
    throw new LandingError(
      'INVALID_PHONE',
      settings.language === 'bn' ? 'সঠিক মোবাইল নম্বর দিন (01XXXXXXXXX)' : 'Enter a valid mobile number',
    )
  }
  const lines = checkLines(view, input.lines)
  const items = () => {
    const variants = new Map(view.products.flatMap((p) => p.variants.map((v) => [v.id, { p, v }] as const)))
    return lines.map((l) => {
      const { p, v } = variants.get(l.variantId)!
      return {
        variantId: v.id,
        productId: p.id,
        title: p.variants.length > 1 ? `${p.title} - ${v.title}` : p.title,
        quantity: l.quantity,
        priceCents: v.priceCents,
      }
    })
  }

  // A retried submit (lost response, double tap after a timeout) carries the same event id: answer with the order
  // already placed instead of making a second one
  if (input.eventId) {
    const [seen] = await conn
      .select()
      .from(landingOrders)
      .where(and(eq(landingOrders.shopId, page.shopId), eq(landingOrders.eventId, input.eventId)))
      .limit(1)
    if (seen) {
      return {
        orderId: seen.orderId,
        orderNumber: seen.orderNumber,
        totalCents: seen.totalCents,
        currency: seen.currency,
        paymentUrl: null,
        paymentError: null,
        eventId: seen.eventId,
        items: items(),
      }
    }
  }

  const cart = await cartService.create(page.shopId, channelId, conn, lines, settings.language)
  const note = [
    preorder ? 'PRE-ORDER' : null,
    `Landing page: /lp/${page.slug}`,
    input.attribution?.utmCampaign ? `Campaign: ${input.attribution.utmCampaign}` : null,
    input.note?.trim() ? `Buyer's note: ${input.note.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n')
  const placed = await checkoutService.complete(
    page.shopId,
    cart.token,
    {
      email: input.email || placeholderEmail(phone),
      name: input.name,
      phone,
      shippingAddress: checkoutService.toMailingAddress({
        lastName: input.name,
        address1: input.address,
        city: cityOf(input.address),
        countryCode: settings.country,
        phone,
      }),
      shippingRateId: input.shippingRateId || undefined,
      paymentMethodId: input.paymentMethodId || undefined,
      note,
    },
    { returnUrl: ctx.returnUrl(cart.token), visitorIp: ctx.visitorIp },
    conn,
  )
  const [order] = await conn
    .select({ totalCents: orders.totalCents, currency: orders.currency })
    .from(orders)
    .where(eq(orders.id, placed.orderId))

  const attribution: LandingAttribution = Object.fromEntries(
    Object.entries(input.attribution ?? {}).filter(([, v]) => typeof v === 'string' && v.trim() !== ''),
  )
  await conn
    .insert(landingOrders)
    .values({
      shopId: page.shopId,
      landingPageId: page.id,
      orderId: placed.orderId,
      orderNumber: placed.orderNumber,
      eventId: input.eventId ?? null,
      attribution,
      totalCents: order!.totalCents,
      currency: order!.currency,
    })
    .onConflictDoNothing()

  return {
    orderId: placed.orderId,
    orderNumber: placed.orderNumber,
    totalCents: order!.totalCents,
    currency: order!.currency,
    paymentUrl: placed.paymentUrl,
    paymentError: placed.paymentError,
    eventId: input.eventId ?? null,
    items: items(),
  }
}
