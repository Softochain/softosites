// SoftoChain POS: sales rung up at a counter (the POS app, apps/pos). A POS sale is an ordinary order, so stock, reports,
// refunds and webhooks all work as for online orders, with these differences:
// - it is on the "Point of Sale" channel (handle `pos`, made on first use) and tagged `pos`, its register and `pos-<key>`
// - the client's key makes it idempotent: replaying the same sale (an offline queue syncing twice) returns the first order
// - prices come from the catalog; the cashier may take money off a line or the whole order, and cash totals may be rounded
// - it is paid by any mix of cash (with change), card, bKash and credit ("due"), each kept as its own transaction
// - the goods leave with the customer: the order is fulfilled at once
// - a sale made offline is never refused for stock that ran out meanwhile (the goods are already gone): stock goes below
//   zero and the order is tagged `pos-stock-conflict` for staff to recount
// - no order emails: the POS prints (or texts/emails) its own receipt. Webhooks fire as usual.
import { and, asc, desc, eq, gte, ilike, isNotNull, lt, or, sql } from 'drizzle-orm'
import { variantService } from '@shopnex/catalog'
import { productVariants, products } from '@shopnex/catalog/schema'
import { channelService } from '@shopnex/channels'
import { channels } from '@shopnex/channels/schema'
import { customerService, bdMobile } from '@shopnex/customers'
import { customers } from '@shopnex/customers/schema'
import { shops } from '@shopnex/core/schema'
import type { Conn } from '@shopnex/db'
import { emit } from '@shopnex/webhooks'
import { OrderError } from './orders.errors'
import { checkLowStock, getById, logEvent, normalizeTags, refund } from './orders'
import { fulfillments, orderItems, orders, orderTransactions, type RefundLine, type TaxLine } from './orders.schema'
import {
  type PosTax,
  type PosTender,
  PosPaymentError,
  posTotals,
  settlePayment,
} from './pos-math'

export const POS_CHANNEL_HANDLE = 'pos'
export const POS_TAG = 'pos'
export const POS_CONFLICT_TAG = 'pos-stock-conflict'
/** Where a sale without a customer is filed: the reserved .invalid domain is never emailed */
export const WALK_IN_EMAIL = 'walk-in@pos.invalid'
/** Gateway of each tender's transaction */
export const POS_GATEWAY = { cash: 'pos_cash', card: 'pos_card', bkash: 'pos_bkash' } as const
const KEY = /^[A-Za-z0-9_-]{8,36}$/

export type PosSaleInput = {
  /** The client's id for this sale (8-36 of A-Z a-z 0-9 _ -): the same key never makes a second order */
  key: string
  customerId?: string
  /** A Bangladeshi mobile: finds the customer, or files a new one under it */
  phone?: string
  name?: string
  items: { variantId: string; quantity: number; discountCents?: number }[]
  orderDiscountCents?: number
  /** VAT the shop charges at the counter (none when omitted) */
  tax?: PosTax | null
  /** Cash rounding step in minor units (e.g. 500 = ৳5), 0 for none */
  roundingStepCents?: number
  tenders: PosTender[]
  /** The register's short handle, kept as a tag (e.g. "front-desk") */
  register?: string
  /** Who rang it up (the staff member's email), for the timeline */
  cashier?: string | null
  note?: string
  /** Rung up offline and synced later: sells past zero stock instead of failing */
  offline?: boolean
  /** When the sale happened on the till (offline sales), for the timeline */
  soldAt?: string
}

export type PosSaleResult = {
  replayed: boolean
  order: NonNullable<Awaited<ReturnType<typeof getById>>>
  changeCents: number
  dueCents: number
  /** Variants that went below zero (offline sales only) */
  stockConflicts: { variantId: string; quantity: number }[]
}

const keyTag = (key: string) => `pos-${key}`

/** The Point of Sale channel, made on first use (not published to: products need not be listed to be sold in person) */
export async function ensurePosChannel(shopId: string, conn: Conn) {
  const [found] = await conn
    .select()
    .from(channels)
    .where(and(eq(channels.shopId, shopId), eq(channels.handle, POS_CHANNEL_HANDLE)))
  if (found) return found
  const [made] = await conn
    .insert(channels)
    .values({ shopId, handle: POS_CHANNEL_HANDLE, name: 'Point of Sale', type: 'headless', autoPublish: false })
    .onConflictDoNothing()
    .returning()
  return made ?? (await channelService.resolve(shopId, undefined, conn))
}

async function findByKey(tx: Conn, shopId: string, key: string) {
  const [row] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), sql`${orders.tags} @> array[${keyTag(key)}]::text[]`))
    .limit(1)
  return row ?? null
}

async function customerFor(tx: Conn, shopId: string, input: PosSaleInput) {
  if (input.customerId) {
    const c = await customerService.getById(shopId, input.customerId, tx)
    if (!c) throw new OrderError('CUSTOMER_NOT_FOUND', 'Customer not found')
    return { customer: c, walkIn: false }
  }
  if (input.phone?.trim()) {
    const c = await customerService.findOrCreateByPhone(shopId, { phone: input.phone, name: input.name?.trim() || null }, tx)
    if (!c) throw new OrderError('CUSTOMER_NOT_FOUND', 'Enter a Bangladeshi mobile number (01XXXXXXXXX)')
    return { customer: c, walkIn: false }
  }
  const c = await customerService.findOrCreateByEmail(shopId, { email: WALK_IN_EMAIL, name: 'Walk-in customer', phone: null }, tx)
  return { customer: c!, walkIn: true }
}

/** Takes the units off stock even when there are not enough (offline sales): untracked variants are left alone */
async function forceTake(tx: Conn, shopId: string, variantId: string, quantity: number) {
  await tx
    .update(productVariants)
    .set({ inventoryQuantity: sql`${productVariants.inventoryQuantity} - ${quantity}` })
    .where(
      and(
        eq(productVariants.shopId, shopId),
        eq(productVariants.id, variantId),
        isNotNull(productVariants.inventoryQuantity),
      ),
    )
}

export function validatePosInput(input: PosSaleInput) {
  if (!KEY.test(input.key ?? '')) throw new OrderError('INVALID_PAYMENT', 'A POS sale needs a key of 8-36 letters, digits, _ or -')
  if (!input.items?.length) throw new OrderError('EMPTY_ORDER', 'Order has no items')
  for (const i of input.items) {
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 100_000) {
      throw new OrderError('INVALID_PAYMENT', 'Each line needs a whole quantity of at least 1')
    }
    if (i.discountCents !== undefined && (!Number.isInteger(i.discountCents) || i.discountCents < 0)) {
      throw new OrderError('INVALID_PAYMENT', 'A line discount is a whole, non-negative amount')
    }
  }
  if (input.orderDiscountCents !== undefined && (!Number.isInteger(input.orderDiscountCents) || input.orderDiscountCents < 0)) {
    throw new OrderError('INVALID_PAYMENT', 'The order discount is a whole, non-negative amount')
  }
  const rate = input.tax?.ratePercent ?? 0
  if (!(rate >= 0 && rate <= 100)) throw new OrderError('INVALID_PAYMENT', 'VAT is between 0 and 100 percent')
}

/** Rings up a sale (see the file header). Replays of the same key return the first order with `replayed: true`. */
export async function createPosSale(shopId: string, input: PosSaleInput, conn: Conn): Promise<PosSaleResult> {
  validatePosInput(input)
  return conn.transaction(async (tx) => {
    // The shop row's lock serialises POS sales of one shop, so two replays of one key cannot both get past the check
    const [shop] = await tx
      .select({ currency: shops.currency, language: shops.language })
      .from(shops)
      .where(eq(shops.id, shopId))
      .for('update')
    if (!shop) throw new OrderError('ORDER_NOT_FOUND', 'Shop not found')
    const existing = await findByKey(tx, shopId, input.key)
    if (existing) {
      const order = (await getById(shopId, existing.id, tx))!
      const owed = await dueOf(tx, existing.id, order.totalCents)
      return { replayed: true, order, changeCents: 0, dueCents: owed, stockConflicts: [] }
    }

    const { customer, walkIn } = await customerFor(tx, shopId, input)
    const channel = await ensurePosChannel(shopId, tx)

    const ids = [...new Set(input.items.map((i) => i.variantId))]
    const rows = await variantService.getManyByIds(shopId, ids, tx)
    const byId = new Map(rows.map((r) => [r.variant.id, r]))
    const missing = ids.filter((id) => !byId.has(id))
    if (missing.length) {
      throw new OrderError('VARIANT_NOT_FOUND', `Variants not found: ${missing.join(', ')}`, { variantIds: missing })
    }
    const lines = input.items.map((i) => {
      const { variant, productTitle, productVendor, imageUrl } = byId.get(i.variantId)!
      return {
        productId: variant.productId,
        variantId: variant.id,
        title: productTitle,
        variantTitle: variant.optionsKey === '' ? null : variant.title,
        sku: variant.sku,
        vendor: productVendor || null,
        imageUrl,
        unitPriceCents: variant.priceCents,
        quantity: i.quantity,
      }
    })
    const totals = posTotals(
      lines.map((l, i) => ({ ...l, discountCents: input.items[i]!.discountCents })),
      { orderDiscountCents: input.orderDiscountCents, tax: input.tax, roundingStepCents: input.roundingStepCents },
    )
    let payment
    try {
      payment = settlePayment(totals.totalCents, input.tenders ?? [], { allowDue: !walkIn })
    } catch (e) {
      if (e instanceof PosPaymentError) throw new OrderError('INVALID_PAYMENT', e.message, { reason: e.code })
      throw e
    }

    // Stock, per variant summed across lines
    const quantities = new Map<string, number>()
    for (const l of lines) quantities.set(l.variantId, (quantities.get(l.variantId) ?? 0) + l.quantity)
    const stockConflicts: PosSaleResult['stockConflicts'] = []
    for (const [variantId, quantity] of quantities) {
      if (!(await variantService.reserveStock(shopId, variantId, quantity, tx))) {
        if (!input.offline) {
          throw new OrderError('OUT_OF_STOCK', `Not enough stock for variant ${variantId}`, {
            variantId,
            available: byId.get(variantId)?.variant.inventoryQuantity ?? 0,
          })
        }
        await forceTake(tx, shopId, variantId, quantity)
        stockConflicts.push({ variantId, quantity })
      }
      await checkLowStock(tx, shopId, variantId, quantity)
    }

    const [numbered] = await tx
      .update(shops)
      .set({ nextOrderNumber: sql`${shops.nextOrderNumber} + 1` })
      .where(eq(shops.id, shopId))
      .returning({ orderNumber: sql<number>`${shops.nextOrderNumber} - 1` })

    const taxLines: TaxLine[] =
      totals.taxCents > 0 ? [{ title: 'VAT', ratePercent: input.tax!.ratePercent, amountCents: totals.taxCents }] : []
    const methods = [...new Set(payment.taken.map((t) => t.method))]
    const methodName = (m: string) => ({ cash: 'Cash', card: 'Card', bkash: 'bKash' })[m] ?? m
    const paymentName = [...methods.map(methodName), ...(payment.dueCents > 0 ? ['Due'] : [])].join(' + ') || 'Cash'
    const register = input.register?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 30)
    const tags = normalizeTags([
      POS_TAG,
      keyTag(input.key),
      ...(register ? [`register-${register}`] : []),
      ...(stockConflicts.length ? [POS_CONFLICT_TAG] : []),
    ])
    const financialStatus =
      payment.takenCents >= totals.totalCents ? 'paid' : payment.takenCents > 0 ? 'partially_paid' : 'pending'

    const [order] = await tx
      .insert(orders)
      .values({
        shopId,
        orderNumber: numbered!.orderNumber,
        channelId: channel.id,
        customerId: customer.id,
        email: customer.email,
        phone: walkIn ? null : (customer.phone ?? bdMobile(input.phone) ?? null),
        currency: shop.currency,
        languageCode: shop.language,
        subtotalCents: totals.subtotalCents,
        shippingCents: 0,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        taxesIncluded: totals.taxesIncluded,
        taxLines,
        discountCodes: [
          ...(totals.lineDiscountTotalCents > 0 || totals.orderDiscountCents > 0 ? ['POS discount'] : []),
          ...(totals.roundingCents > 0 ? ['POS rounding'] : []),
        ],
        // Manual: refunds from the POS settle at once (the cash comes out of the drawer)
        paymentGateway: 'manual',
        paymentMethodName: `POS: ${paymentName}`,
        paymentInstructions: null,
        note: input.note?.trim() || null,
        financialStatus,
        fulfillmentStatus: 'fulfilled',
        tags,
      })
      .returning()
    const items = await tx
      .insert(orderItems)
      .values(
        lines.map((l, i) => ({
          ...l,
          orderId: order!.id,
          discountCents: totals.lineDiscountCents[i]!,
          fulfilledQuantity: l.quantity,
        })),
      )
      .returning()
    await tx.insert(fulfillments).values({
      orderId: order!.id,
      trackingCompany: 'Point of Sale',
      lines: items.map((it) => ({ orderItemId: it.id, quantity: it.quantity })),
    })
    if (payment.taken.length) {
      await tx.insert(orderTransactions).values(
        payment.taken.map((t) => ({
          orderId: order!.id,
          kind: 'sale' as const,
          status: 'success' as const,
          gateway: POS_GATEWAY[t.method],
          amountCents: t.amountCents,
          currency: shop.currency,
          externalId: t.reference,
        })),
      )
    }
    await logEvent(
      tx,
      order!.id,
      'paid',
      `Sold at the counter${register ? ` (${register})` : ''}: ${paymentName}${
        payment.changeCents ? `, change ${payment.changeCents / 100}` : ''
      }${payment.dueCents ? `, due ${payment.dueCents / 100}` : ''}`,
      {
        key: input.key,
        tenders: payment.taken,
        changeCents: payment.changeCents,
        dueCents: payment.dueCents,
        offline: !!input.offline,
        soldAt: input.soldAt ?? null,
      },
      input.cashier ?? null,
    )
    if (stockConflicts.length) {
      await logEvent(
        tx,
        order!.id,
        'note',
        'Synced from an offline till: some items were sold past the stock on hand. Recount them.',
        { stockConflicts },
        input.cashier ?? null,
      )
    }
    await emit(tx, shopId, 'order.created', () => getById(shopId, order!.id, tx))
    if (financialStatus === 'paid') await emit(tx, shopId, 'order.paid', () => getById(shopId, order!.id, tx))
    if (input.soldAt && !Number.isNaN(Date.parse(input.soldAt))) {
      // An offline sale belongs to the day it happened (reports), not the day it synced; never in the future
      const soldAt = new Date(Math.min(Date.parse(input.soldAt), Date.now()))
      await tx.update(orders).set({ createdAt: soldAt }).where(eq(orders.id, order!.id))
    }
    return {
      replayed: false,
      order: (await getById(shopId, order!.id, tx))!,
      changeCents: payment.changeCents,
      dueCents: payment.dueCents,
      stockConflicts,
    }
  })
}

async function dueOf(tx: Conn, orderId: string, totalCents: number) {
  const [paid] = await tx
    .select({ cents: sql<number>`coalesce(sum(${orderTransactions.amountCents}), 0)::int` })
    .from(orderTransactions)
    .where(
      and(eq(orderTransactions.orderId, orderId), eq(orderTransactions.kind, 'sale'), eq(orderTransactions.status, 'success')),
    )
  return Math.max(0, totalCents - (paid?.cents ?? 0))
}

/** Returns from the counter: the goods came back over the counter, so they count as shipped and go back to stock by default */
export async function refundPosSale(
  shopId: string,
  orderId: string,
  input: { lines: RefundLine[]; amountCents?: number; note?: string; author?: string | null },
  conn: Conn,
) {
  const order = await getById(shopId, orderId, conn)
  if (!order || !order.tags.includes(POS_TAG)) throw new OrderError('ORDER_NOT_FOUND', 'POS sale not found')
  return refund(
    shopId,
    orderId,
    {
      lines: input.lines,
      amountCents: input.amountCents,
      note: input.note?.trim() || 'Returned at the counter',
      author: input.author ?? null,
      shipped: true,
    },
    conn,
  )
}

/** Customers by phone (any form a cashier types) or name, for the till's lookup */
export async function findPosCustomers(shopId: string, query: string, conn: Conn) {
  const q = query.trim()
  if (q.length < 2) return []
  const phone = bdMobile(q)
  const digits = q.replace(/\D/g, '')
  return conn
    .select({ id: customers.id, name: customers.name, email: customers.email, phone: customers.phone })
    .from(customers)
    .where(
      and(
        eq(customers.shopId, shopId),
        sql`${customers.email} <> ${WALK_IN_EMAIL}`,
        phone
          ? or(eq(customers.phone, phone), eq(customers.email, `p${phone}@phone.invalid`))
          : digits.length >= 4
            ? ilike(customers.phone, `%${digits}%`)
            : ilike(customers.name, `%${q.replace(/[%_\\]/g, '\\$&')}%`),
      ),
    )
    .orderBy(asc(customers.createdAt))
    .limit(10)
}

/** Variants for the till: an exact barcode or SKU first, then title matches (active products only) */
export async function searchPosVariants(shopId: string, query: string, conn: Conn, limit = 30) {
  const q = query.trim()
  const fields = {
    variantId: productVariants.id,
    productId: productVariants.productId,
    title: products.title,
    variantTitle: productVariants.title,
    optionsKey: productVariants.optionsKey,
    sku: productVariants.sku,
    barcode: productVariants.barcode,
    priceCents: productVariants.priceCents,
    inventoryQuantity: productVariants.inventoryQuantity,
    inventoryPolicy: productVariants.inventoryPolicy,
  }
  const base = and(eq(productVariants.shopId, shopId), eq(products.status, 'active'))
  const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`
  const rows = await conn
    .select(fields)
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      q
        ? and(
            base,
            or(
              eq(productVariants.barcode, q),
              eq(productVariants.sku, q),
              ilike(products.title, like),
              ilike(productVariants.sku, like),
            ),
          )
        : base,
    )
    .orderBy(
      sql`case when ${productVariants.barcode} = ${q} or ${productVariants.sku} = ${q} then 0 else 1 end`,
      desc(products.updatedAt),
      asc(productVariants.position),
    )
    .limit(Math.min(Math.max(limit, 1), 100))
  return rows.map(({ optionsKey, ...r }) => ({ ...r, variantTitle: optionsKey === '' ? null : r.variantTitle }))
}

/** POS sales per day (shop time zone not applied: UTC days unless `tzOffsetMinutes` is given), with their payments */
export async function posDailySales(
  shopId: string,
  range: { from: Date; to: Date; tzOffsetMinutes?: number },
  conn: Conn,
) {
  // A whole number of minutes, inlined so every use of the day expression is the same SQL (GROUP BY must match the select)
  const offset = Math.max(-840, Math.min(840, Math.trunc(range.tzOffsetMinutes ?? 0)))
  const day = sql<string>`to_char(${orders.createdAt} + interval '${sql.raw(String(offset))} minutes', 'YYYY-MM-DD')`
  const inRange = and(
    eq(orders.shopId, shopId),
    sql`${orders.tags} @> array[${POS_TAG}]::text[]`,
    gte(orders.createdAt, range.from),
    lt(orders.createdAt, range.to),
    sql`${orders.cancelledAt} is null`,
  )
  const [sales, money] = await Promise.all([
    conn
      .select({
        day,
        orders: sql<number>`count(*)::int`,
        grossCents: sql<number>`coalesce(sum(${orders.subtotalCents}), 0)::int`,
        discountCents: sql<number>`coalesce(sum(${orders.discountCents}), 0)::int`,
        taxCents: sql<number>`coalesce(sum(${orders.taxCents}), 0)::int`,
        totalCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)::int`,
      })
      .from(orders)
      .where(inRange)
      .groupBy(day)
      .orderBy(day),
    // Payments and refunds, filed under the day of the sale
    conn
      .select({
        day,
        kind: orderTransactions.kind,
        gateway: orderTransactions.gateway,
        amountCents: sql<number>`coalesce(sum(${orderTransactions.amountCents}), 0)::int`,
      })
      .from(orderTransactions)
      .innerJoin(orders, eq(orders.id, orderTransactions.orderId))
      .where(and(inRange, eq(orderTransactions.status, 'success')))
      .groupBy(day, orderTransactions.kind, orderTransactions.gateway),
  ])
  return sales.map((s) => {
    const mine = money.filter((m) => m.day === s.day)
    return {
      ...s,
      refundedCents: mine.filter((m) => m.kind === 'refund').reduce((sum, m) => sum + m.amountCents, 0),
      byMethod: Object.fromEntries(
        mine.filter((m) => m.kind === 'sale').map((m) => [m.gateway.replace(/^pos_/, ''), m.amountCents]),
      ) as Record<string, number>,
    }
  })
}
