// Turns a cart into an order: contact, shipping address, a shipping rate and a payment method.
// Manual payment methods leave the order `pending` (financially) until staff mark it as paid; a payments app
// method (Stripe…) also starts a payment session, and the buyer is sent to its paymentUrl to pay.
import { variantService } from '@shopnex/catalog'
import { createHash } from 'node:crypto'
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { all, type Conn } from '@shopnex/db'
import { customFieldService } from '@shopnex/custom-fields'
import { orderService } from '@shopnex/orders'
import { paymentMethodService, paymentStep } from '@shopnex/payments'
import { calculate, taxRateFor, taxService } from '@shopnex/pricing'
import * as cartService from './cart'
import type { CartView } from './cart'
import * as carrierService from './carrier-services'
import type { QuoteInput } from './carrier-services'
import type { PickupPoint } from '@shopnex/marketplace-sdk/shipping'
import { listShippingRates } from './checkout-settings'
import { CartError } from './cart.errors'
import { shops, type CheckoutFieldRule } from '@shopnex/core/schema'
import { products } from '@shopnex/catalog/schema'
import { checkoutCredit, type CheckoutCredit } from './cart.hooks'
import { type MailingAddress, orders } from '@shopnex/orders/schema'
import { customerService } from '@shopnex/customers'
import { bdMobile, placeholderEmail } from '@shopnex/customers/phone'
import { carts } from './cart.schema'
import { bdAddressFields, checkBdAddress } from './bd/geo'
import * as zoneService from './shipping-zones'

export type CheckoutInput = {
  /**
   * SoftoChain: optional when the order ships to Bangladesh, where the buyer's mobile number is the contact (orders
   * without an email get a placeholder address that is never mailed). Required for other countries.
   */
  email?: string | null
  name?: string
  phone?: string
  shippingAddress?: MailingAddress
  /** Defaults to the shop's first active rate */
  shippingRateId?: string
  /**
   * Where to collect the parcel, when the chosen carrier rate needs a pickup point (ignored otherwise): one of the
   * points listed for that rate (carrierService.pickupPoints), unchanged, with its signature
   */
  pickupPoint?: (PickupPoint & { signature?: string }) | null
  /** Defaults to the shop's first active method */
  paymentMethodId?: string
  note?: string
  /** A gift card code: pays what it can of the order (see checkoutCredit) */
  giftCardCode?: string
  /** SoftoChain: place it even though the same contact ordered the same items minutes ago (DUPLICATE_ORDER) */
  allowDuplicate?: boolean
  /**
   * SoftoChain: required when the method is bKash Personal (Send Money): the number the buyer sent the money from and
   * the TrxID bKash gave them. The order is placed unpaid until staff verify it (PaymentError INVALID_SENDER_NUMBER,
   * INVALID_TRX_ID, TRX_ID_USED otherwise)
   */
  wallet?: { senderNumber?: string | null; trxId?: string | null } | null
}

type AddressFields = {
  firstName?: string
  lastName: string
  company?: string
  address1: string
  address2?: string
  city: string
  province?: string
  countryCode: string
  zip?: string
  phone?: string
  bd?: { divisionId: string; districtId: string; thanaId?: string | null; area?: string | null } | null
}

// Form/API input → stored MailingAddress (blank optional fields become null)
export function toMailingAddress(a: AddressFields): MailingAddress {
  const opt = (v?: string) => (v?.trim() ? v.trim() : null)
  return {
    firstName: opt(a.firstName),
    lastName: opt(a.lastName),
    company: opt(a.company),
    address1: a.address1.trim(),
    address2: opt(a.address2),
    city: a.city.trim(),
    province: opt(a.province),
    countryCode: a.countryCode.toUpperCase(),
    zip: opt(a.zip),
    phone: opt(a.phone),
    ...(a.bd
      ? {
          bd: {
            divisionId: a.bd.divisionId,
            districtId: a.bd.districtId,
            thanaId: a.bd.thanaId || null,
            area: a.bd.area?.trim() || null,
          },
        }
      : {}),
  }
}

// ——— SoftoChain: phone-first contact for Bangladesh ———

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type BuyerContact = {
  /** What the order and customer are stored with: the buyer's email, or the placeholder for their phone */
  email: string
  /** 01XXXXXXXXX when the buyer gave a Bangladeshi mobile number */
  phone: string | null
  /** No real email: the customer is found by phone and no email is ever sent */
  phoneOnly: boolean
}

/**
 * Who the buyer is and how to reach them. Shipping to Bangladesh, a valid mobile number (01XXXXXXXXX, from the buyer
 * or the address) is required and email is optional. Elsewhere email is required, as before. Without any address,
 * either works.
 */
export function buyerContact(input: {
  email?: string | null
  phone?: string | null
  shippingAddress?: { countryCode: string; phone?: string | null } | null
}): BuyerContact {
  const email = input.email?.trim().toLowerCase() || null
  if (email && !EMAIL.test(email)) throw new CartError('INVALID_EMAIL', 'Enter a valid email address', { field: 'email' })
  const rawPhone = input.phone?.trim() || input.shippingAddress?.phone?.trim() || null
  const phone = rawPhone ? bdMobile(rawPhone) : null
  const country = input.shippingAddress?.countryCode.toUpperCase() ?? null
  if (country === 'BD' || (!country && !email)) {
    if (!rawPhone) {
      throw new CartError(
        'CONTACT_REQUIRED',
        country ? 'Enter your mobile number' : 'Enter your mobile number or email',
        { field: 'phone' },
      )
    }
    if (!phone) {
      throw new CartError('INVALID_PHONE', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)', { field: 'phone' })
    }
  } else if (!email) {
    throw new CartError('CONTACT_REQUIRED', 'Enter your email', { field: 'email' })
  }
  return { email: email ?? placeholderEmail(phone!), phone, phoneOnly: !email }
}

/**
 * A Bangladeshi address picked from the dataset: the ids must belong together, and the plain fields (province =
 * division, city = district, zip = the area's postcode) are filled from them so couriers and emails can read it.
 * Other addresses pass through.
 */
export function normalizeAddress(address: MailingAddress | undefined): MailingAddress | undefined {
  if (!address) return address
  const phone = address.phone ? (bdMobile(address.phone) ?? address.phone) : null
  if (address.countryCode.toUpperCase() !== 'BD' || !address.bd) return { ...address, phone }
  const problem = checkBdAddress(address.bd)
  if (problem) throw new CartError('INVALID_ADDRESS', problem.message, { field: problem.field })
  const fields = bdAddressFields(address.bd)
  return {
    ...address,
    phone,
    countryCode: 'BD',
    province: fields.province,
    city: fields.city ?? address.city,
    address2: address.address2 ?? fields.address2,
    zip: address.zip ?? fields.zip,
  }
}

const DUPLICATE_WINDOW_MS = 10 * 60_000

/** Same contact + same items (order-independent) = same fingerprint */
export function orderFingerprint(shopId: string, contact: BuyerContact, items: { variantId: string; quantity: number }[]) {
  const who = contact.phone ?? contact.email
  const what = items
    .map((i) => `${i.variantId}:${i.quantity}`)
    .sort()
    .join(',')
  return createHash('sha256').update(`${shopId}\n${who}\n${what}`).digest('hex')
}

/** Where the cart ships to, as far as the buyer has said. Carrier services need at least the country. */
export type QuoteAddress = {
  countryCode: string
  province?: string | null
  city?: string | null
  zip?: string | null
  address1?: string | null
  address2?: string | null
  /** SoftoChain: the Bangladeshi district/thana picked, for shipping zones */
  bd?: { districtId?: string | null; thanaId?: string | null } | null
}

// What a carrier service is told about the cart and where it goes (and, when the order is placed, the point chosen)
function quoteInput(cart: CartView, address: QuoteAddress, pickupPoint?: PickupPoint | null): QuoteInput {
  return {
    currency: cart.currency,
    subtotalCents: cart.subtotalCents,
    customFields: cart.customFields,
    ...(pickupPoint !== undefined ? { pickupPoint } : {}),
    destination: {
      countryCode: address.countryCode.toUpperCase(),
      province: address.province ?? null,
      city: address.city ?? null,
      zip: address.zip ?? null,
      address1: address.address1 ?? null,
      address2: address.address2 ?? null,
    },
    items: cart.lines.map((l) => ({
      sku: l.sku,
      fulfilledBy: l.fulfilledBy,
      title: l.isDefaultVariant ? l.title : `${l.title} - ${l.variantTitle}`,
      quantity: l.quantity,
      priceCents: l.unitPriceCents,
    })),
  }
}

// What the buyer can choose for this subtotal: shipping rates (with free-shipping thresholds applied)
// and payment methods. Hosted checkout and the Storefront API both use this. With the cart and a destination
// it also asks the shop's carrier services (apps) for live rates, which replace the shop's flat rates when they
// price the cart.
export async function options(
  shopId: string,
  subtotalCents: number,
  conn: Conn,
  quote?: { cart: CartView; address?: QuoteAddress },
) {
  const bdDestination =
    quote?.address?.countryCode?.toUpperCase() === 'BD' && quote.address.bd ? quote.address.bd : null
  const [rates, methods, carrierServices, carrierRates, fields, zoneQuote] = await all(conn, [
    () => listShippingRates(shopId, { activeOnly: true }, conn),
    () => paymentMethodService.list(shopId, { activeOnly: true }, conn),
    () => carrierService.list(shopId, { usableOnly: true }, conn),
    async () =>
      quote?.address?.countryCode
        ? carrierService.quote(shopId, quoteInput(quote.cart, quote.address), conn)
        : Promise.resolve([]),
    () => checkoutFields(shopId, conn),
    async () =>
      bdDestination && quote
        ? zoneService.quote(shopId, bdDestination, { subtotalCents, lines: quote.cart.lines }, conn)
        : Promise.resolve(null),
  ])
  return {
    // Which of the buyer's optional fields the checkout shows, and which it needs (Settings → General)
    fields,
    // Carrier services quote once the buyer's address is known: the checkout asks again as they type it
    liveRates: carrierServices.length > 0,
    // SoftoChain: the zone's delivery estimate and how far the cart is from free shipping, for the BD address picked
    shippingNote:
      carrierRates.length === 0 && zoneQuote
        ? { estimate: zoneQuote.estimate, freeShippingGapCents: zoneQuote.freeShippingGapCents }
        : null,
    // When a carrier app prices the cart, only its rates are on offer. Otherwise a shipping zone that covers the BD
    // address picked (SoftoChain), and otherwise (no address yet, nothing covers it) the shop's own flat rates are.
    shippingRates:
      carrierRates.length === 0 && zoneQuote
        ? [
            {
              id: zoneService.zoneRateId(zoneQuote.zoneId),
              title: zoneQuote.name,
              priceCents: zoneQuote.priceCents,
              freeAboveCents: null as number | null,
              description: zoneQuote.estimate,
              carrier: null as string | null,
              pickupPoint: false,
            },
          ]
        : carrierRates.length > 0
        ? carrierRates.map((r) => ({
            id: r.id,
            title: r.title,
            priceCents: r.priceCents,
            freeAboveCents: null,
            description: r.description,
            carrier: r.carrier,
            pickupPoint: r.pickupPoint,
          }))
        : rates.map((r) => ({
            id: r.id,
            title: r.name,
            priceCents: orderService.shippingPrice(r, subtotalCents),
            freeAboveCents: r.freeAboveCents,
            description: null as string | null,
            carrier: null as string | null,
            pickupPoint: false,
          })),
    paymentMethods: methods.map((m) => ({
      id: m.id,
      name: m.name,
      additionalDetails: m.additionalDetails,
      offsite: m.provider === 'app',
      // SoftoChain: bKash Personal shows the shop's number and asks for the sender number and TrxID
      kind: m.provider === 'manual' ? m.kind : ('standard' as const),
      walletNumber: m.provider === 'manual' && m.kind === 'bkash_personal' ? m.walletNumber : null,
    })),
  }
}

export type CheckoutFields = { phone: CheckoutFieldRule; company: CheckoutFieldRule; address2: CheckoutFieldRule }

/** The shop's rules for the buyer's phone, company and second address line: hidden, optional or required */
export async function checkoutFields(shopId: string, conn: Conn): Promise<CheckoutFields> {
  const [shop] = await conn
    .select({ phone: shops.checkoutPhone, company: shops.checkoutCompany, address2: shops.checkoutAddress2 })
    .from(shops)
    .where(eq(shops.id, shopId))
  return shop ?? { phone: 'optional', company: 'optional', address2: 'optional' }
}

/**
 * The first field the shop requires that this order lacks, or null. Required is enforced here, not only in the
 * hosted checkout, so an order placed through the API follows the same rules. The phone counts from the buyer or
 * the shipping address; company and second line only matter when there is a shipping address.
 */
export function missingField(
  fields: CheckoutFields,
  input: {
    phone?: string | null
    shippingAddress?: { phone?: string | null; company?: string | null; address2?: string | null } | null
  },
): keyof CheckoutFields | null {
  const filled = (v: string | null | undefined) => typeof v === 'string' && v.trim().length > 0
  if (fields.phone === 'required' && !filled(input.phone) && !filled(input.shippingAddress?.phone)) return 'phone'
  const a = input.shippingAddress
  if (a && fields.company === 'required' && !filled(a.company)) return 'company'
  if (a && fields.address2 === 'required' && !filled(a.address2)) return 'address2'
  return null
}

const MISSING_MESSAGE: Record<keyof CheckoutFields, string> = {
  phone: 'Enter a phone number',
  company: 'Enter a company',
  address2: 'Enter the apartment, suite, etc.',
}

// What tax depends on besides the cart: the shop's rates (public — they're shown at checkout) and settings.
// The hosted checkout passes this to the browser to update totals as the buyer types the address.
export async function taxContext(shopId: string, conn: Conn) {
  const [[shop], rates] = await all(conn, [
    () =>
      conn
        .select({ taxesIncluded: shops.taxesIncluded, taxShipping: shops.taxShipping })
        .from(shops)
        .where(eq(shops.id, shopId)),
    () => taxService.list(shopId, conn),
  ])
  return {
    taxesIncluded: shop?.taxesIncluded ?? false,
    taxShipping: shop?.taxShipping ?? false,
    taxRates: rates.map((r) => ({
      countryCode: r.countryCode,
      province: r.province,
      name: r.name,
      ratePercent: r.ratePercent,
    })),
  }
}

// Totals the buyer would pay for this cart with a shipping rate (default: the first) and address.
// Without an address tax is unknown: taxCents is null and the total excludes it.
export async function estimate(
  shopId: string,
  cart: CartView,
  conn: Conn,
  input: { shippingRateId?: string; address?: QuoteAddress; giftCardCode?: string; visitorIp?: string | null } = {},
) {
  const [{ shippingRates }, tax] = await all(conn, [
    () => options(shopId, cart.subtotalCents, conn, { cart, address: input.address }),
    () => taxContext(shopId, conn),
  ])
  const rate = input.shippingRateId ? shippingRates.find((r) => r.id === input.shippingRateId) : shippingRates[0]
  if (input.shippingRateId && !rate) throw new CartError('INVALID_SHIPPING_RATE', 'Choose an available shipping method')
  const totals = calculate({
    lines: cart.lines.map((l) => l.lineTotalCents),
    shippingCents: rate?.priceCents ?? 0,
    discounts: cart.discounts,
    lineItems: cart.lines.map((l) => ({
      productId: l.productId,
      collectionIds: l.collectionIds,
      unitPriceCents: l.unitPriceCents,
      quantity: l.quantity,
    })),
    shippingCountry: input.address?.countryCode ?? null,
    taxRate: taxRateFor(tax.taxRates, input.address),
    taxesIncluded: tax.taxesIncluded,
    taxShipping: tax.taxShipping,
  })
  // What a gift card would pay. Without an address tax is unknown, so this is the total without it.
  const giftCardLinesCents = cart.lines.reduce(
    (sum, l, i) => sum + (l.isGiftCard ? l.lineTotalCents - totals.lineDiscountCents[i]! : 0),
    0,
  )
  const credit = input.giftCardCode?.trim()
    ? await runCredit(conn, {
        shopId,
        code: input.giftCardCode,
        currency: cart.currency,
        ip: input.visitorIp ?? null,
        eligibleCents: Math.max(0, totals.totalCents - giftCardLinesCents),
        orderId: null,
      })
    : { credits: [], error: null }
  const creditCents = credit.credits.reduce((sum, c) => sum + c.amountCents, 0)
  return {
    ...totals,
    taxCents: input.address ? totals.taxCents : null,
    credits: credit.credits,
    creditError: credit.error,
    /** What is left for a payment method to take */
    dueCents: totals.totalCents - creditCents,
  }
}

// What the order's gift card products cost (after their share of discounts): a gift card can't pay for another gift card
async function giftCardLines(
  tx: Conn,
  items: { productId: string | null; unitPriceCents: number; quantity: number; discountCents: number }[],
) {
  const productIds = items.flatMap((i) => (i.productId ? [i.productId] : []))
  if (productIds.length === 0) return 0
  const gift = new Set(
    (
      await tx
        .select({ id: products.id, isGiftCard: products.isGiftCard })
        .from(products)
        .where(inArray(products.id, productIds))
    )
      .filter((p) => p.isGiftCard)
      .map((p) => p.id),
  )
  return items.reduce(
    (sum, i) => (i.productId && gift.has(i.productId) ? sum + i.unitPriceCents * i.quantity - i.discountCents : sum),
    0,
  )
}

async function runCredit(
  conn: Conn,
  payload: {
    shopId: string
    code: string
    currency: string
    ip: string | null
    eligibleCents: number
    orderId: string | null
  },
): Promise<{ credits: CheckoutCredit[]; error: string | null }> {
  const state = { ...payload, credits: [] as CheckoutCredit[], error: null as string | null }
  await checkoutCredit.run(conn, state)
  return { credits: state.credits, error: state.error }
}

export type CompleteOptions = {
  /** Where a payments app sends the buyer back after paying: the order's confirmation page */
  returnUrl: string
  /** The visitor's address, for limits on guessing gift card codes */
  visitorIp?: string | null
}

/**
 * Places the order, then (payments app methods) starts its payment. `paymentUrl` is where the buyer pays;
 * null for manual methods, or when the app couldn't be reached (`paymentError`): the order is placed and
 * unpaid, and completing again retries. Completing an unpaid, already completed cart picks the payment up again.
 */
export async function complete(shopId: string, token: string, input: CheckoutInput, opts: CompleteOptions, conn: Conn) {
  // A gift card code is checked before the order is placed, outside its transaction: wrong guesses are counted against the
  // visitor there (the counters use the shared connection), and a code that can't be used says so before anything is created
  if (input.giftCardCode?.trim()) {
    const found = await cartService.findByToken(shopId, token, conn)
    if (found && found.status !== 'completed') {
      const check = await runCredit(conn, {
        shopId,
        code: input.giftCardCode,
        currency: (await cartService.view(found, conn)).currency,
        ip: opts.visitorIp ?? null,
        eligibleCents: Number.MAX_SAFE_INTEGER,
        orderId: null,
      })
      if (check.error) throw new CartError('GIFT_CARD_NOT_APPLICABLE', check.error)
    }
  }
  const placed = await placeOrder(shopId, token, input, conn)
  // SoftoChain (WS-2): the payment step (modules/payments/src/payment-step.ts) decides what is paid online now: a
  // payments-app method takes what is due (a gift card may have paid part), a COD order with an advance pays the
  // advance through the shop's advance method, anything else nothing.
  const step = await paymentStep.begin(
    shopId,
    placed.orderId,
    { returnUrl: opts.returnUrl, paymentMethodId: placed.paymentMethodId },
    conn,
  )
  return { ...placed, paymentUrl: step.paymentUrl, paymentError: step.paymentError }
}

// One transaction: lock cart → create order (prices snapshotted, stock reserved) → mark cart completed.
// Idempotent: completing an already-completed cart returns the same order instead of creating another.
// A shop without shipping rates charges no shipping; a shop with payment methods requires one.
async function placeOrder(shopId: string, token: string, rawInput: CheckoutInput, conn: Conn) {
  // SoftoChain: the contact and a BD address are checked before anything else, so a bad number fails fast
  const shippingAddress = normalizeAddress(rawInput.shippingAddress)
  const input = { ...rawInput, shippingAddress }
  const contact = buyerContact(input)
  // The rule of `options` applies here too: when a carrier app prices the cart only its rates are on offer, and the
  // price is its answer now (asked again here, outside the transaction since it calls another server), whatever the
  // browser showed
  let carrierRate: Awaited<ReturnType<typeof carrierService.quote>>[number] | null = null
  // Only a point this instance listed for the chosen rate counts (the API can send anything); stored shape
  const chose = input.shippingRateId
  const point = input.pickupPoint && chose ? carrierService.verifyPickupPoint(shopId, chose, input.pickupPoint) : null
  const found = await cartService.findByToken(shopId, token, conn)
  if (found && found.status !== 'completed') {
    if (input.shippingAddress?.countryCode) {
      const quoted = await carrierService.quote(
        shopId,
        quoteInput(await cartService.view(found, conn), input.shippingAddress, point),
        conn,
      )
      if (quoted.length > 0) {
        carrierRate = (chose ? quoted.find((r) => r.id === chose) : quoted[0]) ?? null
        if (!carrierRate) throw new CartError('INVALID_SHIPPING_RATE', 'Choose an available shipping method')
        if (carrierRate.pickupPoint && !point)
          throw new CartError('PICKUP_POINT_REQUIRED', 'Choose a pickup point from the list for this shipping method')
      }
    }
    if (!carrierRate && chose && carrierService.isCarrierRateId(chose) && !zoneService.isZoneRateId(chose)) {
      throw new CartError(
        'INVALID_SHIPPING_RATE',
        input.shippingAddress
          ? 'Choose an available shipping method'
          : 'Enter your address to choose a shipping method',
      )
    }
  }
  return conn.transaction(async (tx) => {
    const cart = await cartService.lockForCheckout(tx, shopId, token)
    if (!cart) throw new CartError('CART_NOT_FOUND', 'Cart not found or expired')
    if (cart.status === 'completed' && cart.orderId) {
      const [order] = await tx
        .select({ orderNumber: orders.orderNumber })
        .from(orders)
        .where(eq(orders.id, cart.orderId))
      return {
        orderId: cart.orderId,
        orderNumber: order!.orderNumber,
        alreadyCompleted: true,
        // Retrying: the method of the last attempt
        paymentMethodId: null as string | null,
      }
    }

    const items = await cartService.lineInputs(tx, cart.id)
    if (items.length === 0) throw new CartError('EMPTY_CART', 'Cart is empty')

    // SoftoChain duplicate-order protection: the same contact ordering the same items again within minutes (a double
    // tap, a reload, a second tab: each has its own cart) is refused unless the buyer confirms. The advisory lock makes
    // two simultaneous attempts queue, so the second one sees the first.
    const fingerprint = orderFingerprint(shopId, contact, items)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${fingerprint}))`)
    if (!input.allowDuplicate) {
      const [dup] = await tx
        .select({ orderNumber: orders.orderNumber })
        .from(carts)
        .innerJoin(orders, eq(orders.id, carts.orderId))
        .where(
          and(
            eq(carts.shopId, shopId),
            eq(carts.checkoutFingerprint, fingerprint),
            gt(carts.completedAt, new Date(Date.now() - DUPLICATE_WINDOW_MS)),
            isNull(orders.cancelledAt),
          ),
        )
        .limit(1)
      if (dup) {
        throw new CartError(
          'DUPLICATE_ORDER',
          `You placed this same order a few minutes ago (#${dup.orderNumber}). Place it again?`,
          { orderNumber: dup.orderNumber },
        )
      }
    }

    // A product may have been unpublished (from this channel) or archived since it was added
    const sellable = new Set(
      (
        await variantService.getManyByIds(
          shopId,
          items.map((i) => i.variantId),
          tx,
          { channelId: cart.channelId },
        )
      )
        .filter((r) => r.productStatus === 'active')
        .map((r) => r.variant.id),
    )
    const unsellable = items.map((i) => i.variantId).filter((id) => !sellable.has(id))
    if (unsellable.length) {
      throw new CartError('VARIANT_NOT_FOUND', 'Some items are no longer available', { variantIds: unsellable })
    }

    const [shop] = await tx
      .select({
        shipToCountries: shops.shipToCountries,
        phone: shops.checkoutPhone,
        company: shops.checkoutCompany,
        address2: shops.checkoutAddress2,
      })
      .from(shops)
      .where(eq(shops.id, shopId))
    // A shop that lists the countries it sells to doesn't ship anywhere else (an empty list = no limit)
    const country = input.shippingAddress?.countryCode.toUpperCase()
    const shipToCountries = shop?.shipToCountries ?? []
    if (country && shipToCountries.length > 0 && !shipToCountries.includes(country)) {
      throw new CartError('INVALID_SHIPPING_RATE', "We can't ship to this country")
    }
    // The fields the shop requires at checkout (Settings → General → Checkout fields)
    const missing = shop ? missingField(shop, input) : null
    if (missing) throw new CartError('CHECKOUT_FIELD_REQUIRED', MISSING_MESSAGE[missing], { field: missing })

    const [rates, methods] = await all(tx, [
      () => listShippingRates(shopId, { activeOnly: true }, tx),
      () => paymentMethodService.list(shopId, { activeOnly: true }, tx),
    ])
    // SoftoChain: a zone covering the BD address prices the order (after carrier apps, before flat rates); the price
    // is worked out again here from the zone, whatever the browser showed
    let zoneRate: { name: string; id: string; priceCents: number; freeAboveCents: null } | null = null
    if (!carrierRate && input.shippingAddress?.countryCode.toUpperCase() === 'BD' && input.shippingAddress.bd) {
      const view = await cartService.view(cart, tx)
      const zone = await zoneService.quote(
        shopId,
        input.shippingAddress.bd,
        { subtotalCents: view.subtotalCents, lines: items },
        tx,
      )
      if (zone) {
        zoneRate = { name: zone.name, id: zoneService.zoneRateId(zone.zoneId), priceCents: zone.priceCents, freeAboveCents: null }
      }
    }
    if (chose && zoneService.isZoneRateId(chose) && zoneRate?.id !== chose) {
      throw new CartError('INVALID_SHIPPING_RATE', 'Choose an available shipping method')
    }
    if (zoneRate && chose && chose !== zoneRate.id) {
      throw new CartError('INVALID_SHIPPING_RATE', 'Choose an available shipping method')
    }
    const rate = carrierRate
      ? { name: carrierRate.title, id: carrierRate.id, priceCents: carrierRate.priceCents, freeAboveCents: null }
      : zoneRate
        ? zoneRate
        : input.shippingRateId
        ? rates.find((r) => r.id === input.shippingRateId)
        : rates[0]
    if (input.shippingRateId && !rate)
      throw new CartError('INVALID_SHIPPING_RATE', 'Choose an available shipping method')
    // Shipping that comes from carrier apps is charged for: with no method chosen, or none offered for this address,
    // the order would ship for free
    if (!rate && (await carrierService.list(shopId, { usableOnly: true }, tx)).length > 0) {
      throw new CartError('INVALID_SHIPPING_RATE', "We can't ship to this address: no shipping method is available")
    }
    const method = input.paymentMethodId ? methods.find((m) => m.id === input.paymentMethodId) : methods[0]
    if (input.paymentMethodId && !method)
      throw new CartError('INVALID_PAYMENT_METHOD', 'Choose an available payment method')

    // A phone-only buyer is found by their number (guest orders by phone share one customer)
    const phoneCustomer = contact.phoneOnly
      ? await customerService.findOrCreateByPhone(shopId, { phone: contact.phone!, name: input.name ?? null }, tx)
      : null
    const order = await orderService.create(
      shopId,
      {
        ...(phoneCustomer ? { customerId: phoneCustomer.id } : {}),
        email: contact.email,
        name: input.name,
        phone: contact.phone ?? input.phone,
        shippingAddress: input.shippingAddress,
        note: input.note,
        items,
        shipping: rate && {
          title: rate.name,
          code: rate.id,
          priceCents: rate.priceCents,
          freeAboveCents: rate.freeAboveCents,
          pickupPoint: carrierRate?.pickupPoint ? point : null,
        },
        payment: method && {
          gateway: method.provider === 'app' ? (method.gateway ?? 'app') : 'manual',
          name: method.name,
          instructions: method.instructions,
        },
        discountCode: cart.discountCode ?? undefined,
        channelId: cart.channelId,
        // A field deleted since the buyer's choice was saved no longer takes part
        customFields: await customFieldService.dropUndefined(shopId, 'order', cart.customFields, tx),
      },
      tx,
    )
    // SoftoChain (WS-2): the shop's cash-on-delivery rules (advance, COD limit, blocked phones); throws
    // COD_NOT_ALLOWED, rolling the order back, when COD is refused for it
    await paymentStep.prepare(tx, { shopId, order, method, wallet: input.wallet })
    // A gift card pays first; what is left goes to the payment method. A code that can't be used refuses the order.
    if (input.giftCardCode?.trim()) {
      const giftCardLinesCents = await giftCardLines(tx, order.items)
      const spend = await runCredit(tx, {
        shopId,
        code: input.giftCardCode,
        currency: order.currency,
        ip: null,
        eligibleCents: Math.max(0, order.totalCents - giftCardLinesCents),
        orderId: order.id,
      })
      if (spend.error) throw new CartError('GIFT_CARD_NOT_APPLICABLE', spend.error)
    }
    await cartService.markCompleted(tx, cart.id, order, fingerprint)
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      alreadyCompleted: false,
      paymentMethodId: method?.id ?? null,
    }
  })
}
