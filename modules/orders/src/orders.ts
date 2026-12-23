// Business logic only — no HTTP / oRPC / Hono imports in this module.
// Every query is scoped by shopId; there is deliberately no unscoped variant.
// Lifecycle follows Shopify: payment (financialStatus) and shipping (fulfillmentStatus) move independently;
// cancelling is its own fact (cancelledAt) and voids or refunds the payment.
import { and, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import { collectionService, variantService } from '@shopnex/catalog'
import { channelService } from '@shopnex/channels'
import { customerService } from '@shopnex/customers'
import { all, type Conn } from '@shopnex/db'
import { customFieldService, type CustomFieldUpdates } from '@shopnex/custom-fields'
import { calculate, discountService, taxService } from '@shopnex/pricing'
import { redeemDiscount, resolveDiscounts } from './discount-redemptions'
import { formatMoney } from '@shopnex/storefront-sdk/money'
import { emit } from '@shopnex/webhooks'
import { OrderError } from './orders.errors'
import { inventoryLow, orderCreditRefunded, orderEvent, orderFullyRefunded } from './orders.hooks'
import { shops } from '@shopnex/core/schema'
import { productVariants } from '@shopnex/catalog/schema'
import {
  type CancelReason,
  type OrderEventKind,
  type OrderEventData,
  type OrderItem,
  type OrderLineQuantity,
  orderEvents,
  orderRefunds,
  type RefundLine,
  type RiskLevel,
  type FinancialStatus,
  fulfillments as fulfillmentsTable,
  GIFT_CARD_GATEWAY,
  type FulfillmentStatus,
  type MailingAddress,
  orderItems,
  orders,
  orderShippingLines,
  orderTransactions,
  orderReturns,
  type PickupPoint,
} from './orders.schema'
import { customers } from '@shopnex/customers/schema'

export type OrderLineInput =
  | { variantId: string; quantity: number }
  // Shorthand for products with a single variant
  | { productId: string; quantity: number }

export type CreateOrderInput = {
  items: OrderLineInput[]
  // Either an existing customer, or an email (guest — matched/created by email)
  customerId?: string
  email?: string
  name?: string
  phone?: string
  shippingAddress?: MailingAddress
  billingAddress?: MailingAddress
  // Delivery method chosen at checkout; free when the subtotal reaches freeAboveCents
  shipping?: {
    title: string
    code: string | null
    priceCents: number
    freeAboveCents: number | null
    /** Where the buyer collects the parcel (a carrier rate that needs a pickup point) */
    pickupPoint?: PickupPoint | null
  }
  // Payment method chosen at checkout (manual methods: paid outside ShopNex, marked as paid by staff)
  payment?: { gateway: string; name: string; instructions: string | null }
  // Case-insensitive. An unusable code fails the order (the buyer was shown the discounted total).
  discountCode?: string
  note?: string
  // Values for the shop's order custom fields (the cart's, from checkout); checked like the admin's
  customFields?: CustomFieldUpdates
  // The channel the order is placed on (checkout passes the cart's); orders made by staff go to the Online Store
  channelId?: string
  /** SoftoChain: cash on delivery (the courier collects the money) */
  cod?: boolean
  /** SoftoChain: staff labels */
  tags?: string[]
}

export type ImportedOrderInput = {
  sourceOrderName: string
  email: string
  name?: string | null
  phone?: string | null
  financialStatus: FinancialStatus
  fulfillmentStatus: FulfillmentStatus
  cancelledAt?: Date | null
  fulfilledAt?: Date | null
  currency: string
  subtotalCents: number
  shippingCents: number
  taxCents: number
  discountCents: number
  totalCents: number
  discountCodes: string[]
  shippingTitle?: string | null
  shippingAddress?: MailingAddress | null
  billingAddress?: MailingAddress | null
  paymentMethodName?: string | null
  note?: string | null
  createdAt: Date
  items: {
    title: string
    variantTitle?: string | null
    sku?: string | null
    vendor?: string | null
    imageUrl?: string | null
    unitPriceCents: number
    quantity: number
    discountCents: number
  }[]
}

export type ListOrdersInput = {
  limit: number
  offset: number
  customerId?: string
  financialStatus?: FinancialStatus
  fulfillmentStatus?: FulfillmentStatus
  /** true: only cancelled; false: only open (not cancelled) */
  cancelled?: boolean
  search?: string
  /** SoftoChain: orders carrying this tag */
  tag?: string
  riskLevel?: RiskLevel
  cod?: boolean
}

// Shipping is free once the subtotal reaches the rate's threshold
export function shippingPrice(rate: { priceCents: number; freeAboveCents: number | null }, subtotalCents: number) {
  return rate.freeAboveCents != null && subtotalCents >= rate.freeAboveCents ? 0 : rate.priceCents
}

// `search` matches the order number (1001 or #1001), the order email or the customer's name
/** How many orders the shop has, counted up to `cap`: enough to know if the list is empty or how many rows to draw, and
 * as fast for a million rows as for ten. */
export async function countUpTo(shopId: string, cap: number, conn: Conn) {
  const rows = await conn.select({ id: orders.id }).from(orders).where(eq(orders.shopId, shopId)).limit(cap)
  return rows.length
}

export async function list(shopId: string, opts: ListOrdersInput, conn: Conn) {
  const filters: (SQL | undefined)[] = [eq(orders.shopId, shopId)]
  if (opts.customerId) filters.push(eq(orders.customerId, opts.customerId))
  if (opts.financialStatus) filters.push(eq(orders.financialStatus, opts.financialStatus))
  if (opts.fulfillmentStatus) filters.push(eq(orders.fulfillmentStatus, opts.fulfillmentStatus))
  if (opts.cancelled !== undefined) {
    filters.push(opts.cancelled ? isNotNull(orders.cancelledAt) : isNull(orders.cancelledAt))
  }
  if (opts.tag) filters.push(sql`${orders.tags} @> array[${opts.tag}]::text[]`)
  if (opts.riskLevel) filters.push(eq(orders.riskLevel, opts.riskLevel))
  if (opts.cod !== undefined) filters.push(eq(orders.cod, opts.cod))
  if (opts.search) {
    const pattern = `%${opts.search.replace(/[\\%_]/g, '\\$&')}%`
    const number = /^#?(\d{1,9})$/.exec(opts.search.trim())?.[1]
    filters.push(
      or(
        ilike(orders.email, pattern),
        ilike(customers.name, pattern),
        number ? eq(orders.orderNumber, Number(number)) : undefined,
      ),
    )
  }
  const where = and(...filters)
  const [rows, [counted]] = await all(conn, [
    () =>
      conn
        .select({ order: orders, customerName: customers.name })
        .from(orders)
        .leftJoin(customers, eq(customers.id, orders.customerId))
        .where(where)
        .orderBy(desc(orders.createdAt))
        .limit(opts.limit)
        .offset(opts.offset),
    () =>
      conn
        .select({ total: count() })
        .from(orders)
        .leftJoin(customers, eq(customers.id, orders.customerId))
        .where(where),
  ])
  return { items: rows.map((r) => ({ ...r.order, customerName: r.customerName })), total: counted?.total ?? 0 }
}

export async function getById(shopId: string, id: string, conn: Conn) {
  const [order] = await conn
    .select()
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.id, id)))
  if (!order) return null
  const [items, shippingLines, transactions, fulfillments, customer, events, refunds, returns] = await all(conn, [
    () => conn.select().from(orderItems).where(eq(orderItems.orderId, id)),
    () => conn.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, id)),
    () =>
      conn
        .select()
        .from(orderTransactions)
        .where(eq(orderTransactions.orderId, id))
        .orderBy(orderTransactions.processedAt),
    () =>
      conn
        .select()
        .from(fulfillmentsTable)
        .where(eq(fulfillmentsTable.orderId, id))
        .orderBy(fulfillmentsTable.createdAt),
    () => (order.customerId ? customerService.getById(shopId, order.customerId, conn) : Promise.resolve(null)),
    () => conn.select().from(orderEvents).where(eq(orderEvents.orderId, id)).orderBy(orderEvents.createdAt),
    () => conn.select().from(orderRefunds).where(eq(orderRefunds.orderId, id)).orderBy(orderRefunds.createdAt),
    () => conn.select().from(orderReturns).where(eq(orderReturns.orderId, id)).orderBy(orderReturns.createdAt),
  ])

  return { ...order, items, shippingLines, transactions, fulfillments, customer, events, refunds, returns }
}

export async function removeMany(shopId: string, ids: string[], conn: Conn) {
  if (!ids.length) return 0
  const deleted = await conn
    .delete(orders)
    .where(and(eq(orders.shopId, shopId), inArray(orders.id, ids)))
    .returning({ id: orders.id })
  return deleted.length
}

/**
 * Adds historical imported orders without reserving stock, capturing payment, or sending order notifications.
 * Orders whose source name was already imported are skipped, so re-uploading a file is safe.
 */
export async function importHistoricalMany(shopId: string, inputs: ImportedOrderInput[], conn: Conn) {
  return conn.transaction(async (tx) => {
    const channel = await channelService.getDefault(shopId, tx)
    const imported = []
    const skipped: string[] = []
    for (const input of inputs) {
      const marker = `[Imported order ${input.sourceOrderName}]`
      const [existing] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.shopId, shopId), sql`left(${orders.note}, ${marker.length}) = ${marker}`))
        .limit(1)
      if (existing) {
        skipped.push(input.sourceOrderName)
        continue
      }
      const customer = await customerService.findOrCreateByEmail(
        shopId,
        {
          email: input.email,
          name: input.name ?? null,
          phone: input.phone ?? null,
          userId: null,
        },
        tx,
      )
      const [shop] = await tx
        .update(shops)
        .set({ nextOrderNumber: sql`${shops.nextOrderNumber} + 1` })
        .where(eq(shops.id, shopId))
        .returning({ orderNumber: sql<number>`${shops.nextOrderNumber} - 1` })
      if (!shop) throw new OrderError('CUSTOMER_NOT_FOUND', 'Shop not found')
      const importedNote = `${marker}${input.note ? `\n${input.note}` : ''}`
      const [order] = await tx
        .insert(orders)
        .values({
          shopId,
          orderNumber: shop.orderNumber,
          channelId: channel.id,
          customerId: customer.id,
          email: input.email,
          phone: input.phone ?? null,
          financialStatus: input.financialStatus,
          fulfillmentStatus: input.fulfillmentStatus,
          cancelledAt: input.cancelledAt ?? null,
          cancelReason: null,
          currency: input.currency,
          subtotalCents: input.subtotalCents,
          shippingCents: input.shippingCents,
          taxCents: input.taxCents,
          discountCents: input.discountCents,
          totalCents: input.totalCents,
          taxesIncluded: false,
          taxLines: [],
          discountCodes: input.discountCodes,
          shippingAddress: input.shippingAddress ?? null,
          billingAddress: input.billingAddress ?? input.shippingAddress ?? null,
          paymentGateway: 'imported',
          paymentMethodName: input.paymentMethodName ?? null,
          note: importedNote,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        })
        .returning()
      await tx.insert(orderItems).values(
        input.items.map((item) => ({
          orderId: order!.id,
          productId: null,
          variantId: null,
          title: item.title,
          variantTitle: item.variantTitle ?? null,
          sku: item.sku ?? null,
          vendor: item.vendor ?? null,
          imageUrl: item.imageUrl ?? null,
          unitPriceCents: item.unitPriceCents,
          quantity: item.quantity,
          discountCents: item.discountCents,
          fulfilledQuantity: input.fulfillmentStatus === 'fulfilled' ? item.quantity : 0,
        })),
      )
      if (input.shippingTitle && input.shippingCents > 0) {
        await tx.insert(orderShippingLines).values({
          orderId: order!.id,
          title: input.shippingTitle,
          code: null,
          priceCents: input.shippingCents,
          discountCents: 0,
        })
      }
      if (input.fulfillmentStatus === 'fulfilled') {
        await tx
          .insert(fulfillmentsTable)
          .values({ orderId: order!.id, createdAt: input.fulfilledAt ?? input.createdAt })
      }
      imported.push(order!)
    }
    return { imported, skipped }
  })
}

// Pass `conn` to run inside an outer transaction (e.g. checkout completing a cart atomically)
export async function create(shopId: string, input: CreateOrderInput, conn: Conn) {
  if (input.items.length === 0) throw new OrderError('EMPTY_ORDER', 'Order has no items')

  return conn.transaction(async (tx) => {
    const customer = input.customerId
      ? await customerService.getById(shopId, input.customerId, tx)
      : input.email
        ? await customerService.findOrCreateByEmail(
            shopId,
            { email: input.email, name: input.name, phone: input.phone ?? input.shippingAddress?.phone ?? null },
            tx,
          )
        : null
    if (!customer) throw new OrderError('CUSTOMER_NOT_FOUND', 'Customer not found (pass customerId or email)')
    const channel = await channelService.resolve(shopId, input.channelId, tx)

    // Resolve every line to a variant. Prices come from the catalog, never from the caller.
    const variantIds = [...new Set(input.items.flatMap((i) => ('variantId' in i ? [i.variantId] : [])))]
    const productIds = [...new Set(input.items.flatMap((i) => ('productId' in i ? [i.productId] : [])))]
    const [byVariant, byProduct] = await all(tx, [
      () => variantService.getManyByIds(shopId, variantIds, tx),
      () => variantService.listForProducts(shopId, productIds, tx),
    ])
    const variants = new Map(byVariant.map((r) => [r.variant.id, r]))
    const missingVariants = variantIds.filter((id) => !variants.has(id))
    if (missingVariants.length) {
      throw new OrderError('VARIANT_NOT_FOUND', `Variants not found: ${missingVariants.join(', ')}`, {
        variantIds: missingVariants,
      })
    }
    const productVariants = new Map<string, typeof byProduct>()
    for (const r of byProduct)
      productVariants.set(r.variant.productId, [...(productVariants.get(r.variant.productId) ?? []), r])
    const missingProducts = productIds.filter((id) => !productVariants.has(id))
    if (missingProducts.length) {
      throw new OrderError('PRODUCT_NOT_FOUND', `Products not found: ${missingProducts.join(', ')}`, {
        productIds: missingProducts,
      })
    }

    const lines = input.items.map((i) => {
      let row
      if ('variantId' in i) {
        row = variants.get(i.variantId)!
      } else {
        const candidates = productVariants.get(i.productId)!
        if (candidates.length !== 1) {
          throw new OrderError('VARIANT_REQUIRED', `Product ${i.productId} has variants: order a variantId`)
        }
        row = candidates[0]!
      }
      const { variant, productTitle, productVendor, imageUrl } = row
      return {
        productId: variant.productId,
        variantId: variant.id,
        title: productTitle,
        // The hidden default variant has no meaningful title
        variantTitle: variant.optionsKey === '' ? null : variant.title,
        sku: variant.sku,
        vendor: productVendor || null,
        imageUrl,
        unitPriceCents: variant.priceCents,
        quantity: i.quantity,
      }
    })
    const subtotalCents = lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0)
    const shippingCents = input.shipping ? shippingPrice(input.shipping, subtotalCents) : 0

    // Locks the discount row until commit (usage limit / once per customer under concurrency)
    // The typed code plus the automatic discounts running now; the engine decides which apply and how they stack
    const found = await resolveDiscounts(tx, shopId, input.discountCode, customer.id)
    if (found.error) throw new OrderError('DISCOUNT_NOT_APPLICABLE', found.error)
    const collectionsByProduct = found.discounts.some((d) => d.appliesTo === 'collections' || d.buyXGetY?.getAppliesTo === 'collections')
      ? await collectionService.idsByProducts(
          lines.flatMap((l) => (l.productId ? [l.productId] : [])),
          tx,
        )
      : new Map<string, string[]>()

    // Take stock (per variant, summed across lines); any shortfall rolls back the whole order
    const quantities = new Map<string, number>()
    for (const l of lines) quantities.set(l.variantId, (quantities.get(l.variantId) ?? 0) + l.quantity)
    for (const [variantId, quantity] of quantities) {
      if (!(await variantService.reserveStock(shopId, variantId, quantity, tx))) {
        const available =
          variants.get(variantId)?.variant.inventoryQuantity ??
          productVariants.get(lines.find((l) => l.variantId === variantId)!.productId)?.[0]?.variant
            .inventoryQuantity ??
          0
        throw new OrderError('OUT_OF_STOCK', `Not enough stock for variant ${variantId}`, { variantId, available })
      }
      await checkLowStock(tx, shopId, variantId, quantity)
    }

    // Next order number, taken under the shop row's lock (concurrent checkouts get consecutive numbers).
    // Prices are in the shop's currency; record it so the order stays correct if the shop changes it later.
    const [shop] = await tx
      .update(shops)
      .set({ nextOrderNumber: sql`${shops.nextOrderNumber} + 1` })
      .where(eq(shops.id, shopId))
      .returning({
        orderNumber: sql<number>`${shops.nextOrderNumber} - 1`,
        currency: shops.currency,
        language: shops.language,
        taxesIncluded: shops.taxesIncluded,
        taxShipping: shops.taxShipping,
      })

    // Tax follows the shipping address (no address, e.g. a manual order: no tax)
    const taxRate = await taxService.rateForAddress(shopId, input.shippingAddress, tx)
    const totals = calculate({
      lines: lines.map((l) => l.unitPriceCents * l.quantity),
      shippingCents,
      discounts: found.discounts.map(discountService.toPricing),
      lineItems: lines.map((l) => ({
        productId: l.productId,
        collectionIds: (l.productId && collectionsByProduct.get(l.productId)) || [],
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
      })),
      shippingCountry: input.shippingAddress?.countryCode ?? null,
      taxRate,
      taxesIncluded: shop!.taxesIncluded,
      taxShipping: shop!.taxShipping,
    })
    if (!totals.discountApplicable) {
      const code = found.discounts.find((d) => d.method === 'code')!
      const why = totals.skippedDiscounts.find((s) => s.method === 'code' && s.reason !== 'not_combinable')?.reason
      throw new OrderError(
        'DISCOUNT_NOT_APPLICABLE',
        why === 'minimum_subtotal' && code.minSubtotalCents != null
          ? `Discount code "${code.code}" needs a subtotal of at least ${formatMoney({ amountMinor: code.minSubtotalCents, currencyCode: shop!.currency })}`
          : why === 'minimum_quantity'
            ? `Discount code "${code.code}" needs at least ${String(code.minQuantity)} items`
            : why === 'outside_shipping_zone'
              ? `Discount code "${code.code}" doesn't apply to this shipping address`
              : `Discount code "${code.code}" doesn't apply to the items in this order`,
      )
    }
    const used = totals.appliedDiscounts.flatMap((a) => found.discounts.filter((d) => d.id === a.id))

    const [order] = await tx
      .insert(orders)
      .values({
        shopId,
        orderNumber: shop!.orderNumber,
        channelId: channel.id,
        customerId: customer.id,
        email: customer.email,
        phone: input.phone ?? input.shippingAddress?.phone ?? null,
        currency: shop!.currency,
        languageCode: shop!.language,
        subtotalCents,
        shippingCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        taxesIncluded: totals.taxesIncluded,
        taxLines: totals.taxLines,
        discountCodes: totals.appliedDiscounts.map((a) => a.code ?? a.title),
        shippingAddress: input.shippingAddress ?? null,
        billingAddress: input.billingAddress ?? input.shippingAddress ?? null,
        paymentGateway: input.payment?.gateway ?? 'manual',
        paymentMethodName: input.payment?.name ?? null,
        paymentInstructions: input.payment?.instructions ?? null,
        note: input.note ?? null,
        customFields: await customFieldService.merge(shopId, 'order', input.customFields ?? {}, {}, tx),
        cod: input.cod ?? false,
        tags: normalizeTags(input.tags ?? []),
      })
      .returning()
    const items = await tx
      .insert(orderItems)
      .values(lines.map((l, i) => ({ ...l, orderId: order!.id, discountCents: totals.lineDiscountCents[i]! })))
      .returning()
    const shippingLines = input.shipping
      ? await tx
          .insert(orderShippingLines)
          .values({
            orderId: order!.id,
            title: input.shipping.title,
            code: input.shipping.code,
            priceCents: shippingCents,
            discountCents: totals.shippingDiscountCents,
            pickupPoint: input.shipping.pickupPoint ?? null,
          })
          .returning()
      : []
    for (const d of used) await redeemDiscount(tx, d, order!)
    await emit(tx, shopId, 'order.created', () => getById(shopId, order!.id, tx))
    await orderEvent.run(tx, { shopId, event: 'order.created', load: () => getById(shopId, order!.id, tx) })
    return { ...order!, items, shippingLines }
  })
}

// Locks the order row for a state change. Throws NOT_FOUND when it isn't in this shop.
export async function lockOrder(tx: Conn, shopId: string, id: string) {
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.id, id)))
    .for('update')
  if (!order) throw new OrderError('ORDER_NOT_FOUND', 'Order not found')
  return order
}

export const touch = (tx: Conn, id: string, patch: Partial<typeof orders.$inferInsert>) =>
  tx
    .update(orders)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(orders.id, id))
    .returning()
    .then((rows) => rows[0]!)

/** SoftoChain: adds a line to the order's timeline (inside the transaction that made the change) */
export async function logEvent(
  tx: Conn,
  orderId: string,
  kind: OrderEventKind,
  message: string,
  data: Record<string, unknown> = {},
  author: string | null = null,
) {
  // Stored as JSON: dates and the like arrive back as strings
  const json = JSON.parse(JSON.stringify(data)) as OrderEventData
  await tx.insert(orderEvents).values({ orderId, kind, message, data: json, author })
}

/** Tags are trimmed, de-duplicated case-insensitively and kept short */
export function normalizeTags(tags: string[]) {
  const seen = new Map<string, string>()
  for (const raw of tags) {
    const tag = raw.trim().replace(/\s+/g, ' ').slice(0, 40)
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag)
  }
  return [...seen.values()].slice(0, 50)
}

/** How many units of a line can still ship: ordered, minus shipped, minus refunded before shipping */
export const fulfillable = (item: Pick<OrderItem, 'quantity' | 'fulfilledQuantity' | 'cancelledQuantity'>) =>
  Math.max(0, item.quantity - item.fulfilledQuantity - item.cancelledQuantity)

/** Shopify displayFulfillmentStatus from the lines: nothing shipped, some shipped with more to go, or all of it */
export function fulfillmentStatusOf(items: Pick<OrderItem, 'quantity' | 'fulfilledQuantity' | 'cancelledQuantity'>[]) {
  if (!items.some((i) => i.fulfilledQuantity > 0)) return 'unfulfilled' as const
  return items.some((i) => fulfillable(i) > 0) ? ('partially_fulfilled' as const) : ('fulfilled' as const)
}

/** Adds up repeated lines and checks each names a line of the order with a whole quantity above zero */
export function mergeLines(lines: OrderLineQuantity[], items: OrderItem[]) {
  const merged = new Map<string, number>()
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Each line needs a quantity of at least 1')
    }
    if (!items.some((i) => i.id === l.orderItemId)) {
      throw new OrderError('ORDER_NOT_FOUND', `Line ${l.orderItemId} is not on this order`)
    }
    merged.set(l.orderItemId, (merged.get(l.orderItemId) ?? 0) + l.quantity)
  }
  return [...merged].map(([orderItemId, quantity]) => ({ orderItemId, quantity, item: items.find((i) => i.id === orderItemId)! }))
}

function parseMetadata(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The shop's low-stock threshold (shop metadata `lowStockThreshold`, default 5) */
export async function lowStockThreshold(tx: Conn, shopId: string) {
  const [shop] = await tx.select({ metadata: shops.metadata }).from(shops).where(eq(shops.id, shopId))
  const raw = parseMetadata(shop?.metadata).lowStockThreshold
  const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN
  return raw !== '' && Number.isInteger(value) && value >= 0 ? value : 5
}

/**
 * SoftoChain: after an order took `taken` units of a variant, alerts when its stock crossed the shop's threshold (above before,
 * at or below now). Untracked variants never alert.
 */
export async function checkLowStock(tx: Conn, shopId: string, variantId: string, taken: number) {
  const [v] = await tx
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      sku: productVariants.sku,
      inventoryQuantity: productVariants.inventoryQuantity,
    })
    .from(productVariants)
    .where(and(eq(productVariants.shopId, shopId), eq(productVariants.id, variantId)))
  if (!v || v.inventoryQuantity == null) return
  const threshold = await lowStockThreshold(tx, shopId)
  if (v.inventoryQuantity > threshold || v.inventoryQuantity + taken <= threshold) return
  const alert = {
    shopId,
    variantId: v.id,
    productId: v.productId,
    sku: v.sku,
    inventoryQuantity: v.inventoryQuantity,
    threshold,
  }
  await inventoryLow.run(tx, alert)
  await emit(tx, shopId, 'inventory.low_stock', () => ({
    variantId: alert.variantId,
    productId: alert.productId,
    sku: alert.sku,
    inventoryQuantity: alert.inventoryQuantity,
    threshold,
  }))
}

// Sets the order's custom field values (null clears one); throws ORDER_NOT_FOUND
export async function setCustomFields(shopId: string, id: string, updates: CustomFieldUpdates, conn: Conn) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    const customFields = await customFieldService.merge(shopId, 'order', updates, order.customFields, tx)
    await touch(tx, id, { customFields })
    await emit(tx, shopId, 'order.updated', () => getById(shopId, id, tx))
    return (await getById(shopId, id, tx))!
  })
}

// Manual payment received (Shopify "Mark as paid"): records a successful sale for the outstanding amount
export async function markAsPaid(shopId: string, id: string, conn: Conn) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    if (order.financialStatus !== 'pending' && order.financialStatus !== 'partially_paid') {
      throw new OrderError('INVALID_STATUS_TRANSITION', `Order is already ${order.financialStatus.replace('_', ' ')}`)
    }
    const [paid] = await tx
      .select({ cents: sql<number>`coalesce(sum(${orderTransactions.amountCents}), 0)::int` })
      .from(orderTransactions)
      .where(
        and(
          eq(orderTransactions.orderId, id),
          eq(orderTransactions.kind, 'sale'),
          eq(orderTransactions.status, 'success'),
        ),
      )
    await tx.insert(orderTransactions).values({
      orderId: id,
      kind: 'sale',
      status: 'success',
      gateway: order.paymentGateway ?? 'manual',
      amountCents: order.totalCents - (paid?.cents ?? 0),
      currency: order.currency,
    })
    const updated = await touch(tx, id, { financialStatus: 'paid' })
    await logEvent(tx, id, 'paid', 'Marked as paid', { amountCents: order.totalCents - (paid?.cents ?? 0) })
    await emit(tx, shopId, 'order.paid', () => getById(shopId, id, tx))
    await orderEvent.run(tx, { shopId, event: 'order.paid', load: () => getById(shopId, id, tx) })
    return updated
  })
}

export type FulfillInput = {
  trackingCompany?: string
  trackingNumber?: string
  trackingUrl?: string
  /** SoftoChain: the lines and quantities in this shipment; omitted: everything still to ship */
  lines?: OrderLineQuantity[]
}

/**
 * Ships some or all of what is left to ship, as one fulfillment with its own tracking (Shopify partial fulfillment). Allowed
 * before payment, as in Shopify. Fires order.partially_fulfilled while lines remain, order.fulfilled when the last ships.
 */
export async function fulfill(shopId: string, id: string, conn: Conn, input: FulfillInput = {}) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    if (order.fulfillmentStatus === 'fulfilled') {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Order is already fulfilled')
    }
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, id))
    const wanted = input.lines?.length
      ? mergeLines(input.lines, items)
      : items.filter((i) => fulfillable(i) > 0).map((item) => ({ orderItemId: item.id, quantity: fulfillable(item), item }))
    // An order without item rows (some imports) still ships as a whole
    if (!wanted.length && items.length) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Nothing is left to ship on this order')
    }
    for (const w of wanted) {
      if (w.quantity > fulfillable(w.item)) {
        throw new OrderError(
          'INVALID_STATUS_TRANSITION',
          `Only ${fulfillable(w.item)} of "${w.item.title}" can still ship`,
          { orderItemId: w.orderItemId, fulfillable: fulfillable(w.item) },
        )
      }
      w.item.fulfilledQuantity += w.quantity
      await tx
        .update(orderItems)
        .set({ fulfilledQuantity: w.item.fulfilledQuantity })
        .where(eq(orderItems.id, w.orderItemId))
    }
    const lines = wanted.map(({ orderItemId, quantity }) => ({ orderItemId, quantity }))
    const [shipment] = await tx
      .insert(fulfillmentsTable)
      .values({
        orderId: id,
        trackingCompany: input.trackingCompany || null,
        trackingNumber: input.trackingNumber || null,
        trackingUrl: input.trackingUrl || null,
        lines,
      })
      .returning()
    const status = items.length ? fulfillmentStatusOf(items) : 'fulfilled'
    const updated = await touch(tx, id, { fulfillmentStatus: status })
    const units = lines.reduce((n, l) => n + l.quantity, 0)
    await logEvent(
      tx,
      id,
      'fulfilled',
      `Shipped ${units} item${units === 1 ? '' : 's'}${input.trackingNumber ? ` (tracking ${input.trackingNumber})` : ''}`,
      { fulfillmentId: shipment!.id, lines, trackingCompany: input.trackingCompany || null },
    )
    const event = status === 'fulfilled' ? 'order.fulfilled' : 'order.partially_fulfilled'
    await emit(tx, shopId, event, () => getById(shopId, id, tx))
    await orderEvent.run(tx, { shopId, event, load: () => getById(shopId, id, tx) })
    return updated
  })
}

/** The shipment a courier update is about: the one named, or the latest still on its way */
async function shipmentFor(tx: Conn, orderId: string, fulfillmentId?: string) {
  const rows = await tx
    .select()
    .from(fulfillmentsTable)
    .where(and(eq(fulfillmentsTable.orderId, orderId), eq(fulfillmentsTable.status, 'success')))
    .orderBy(desc(fulfillmentsTable.createdAt))
  const shipment = fulfillmentId ? rows.find((f) => f.id === fulfillmentId) : (rows.find((f) => !f.returnedAt) ?? rows[0])
  if (!shipment) {
    throw new OrderError(
      fulfillmentId ? 'ORDER_NOT_FOUND' : 'INVALID_STATUS_TRANSITION',
      fulfillmentId ? 'Shipment not found on this order' : 'Ship the order first',
    )
  }
  return shipment
}

/**
 * The parcel reached the customer (staff mark it, or a courier app reports it). Sets the delivery time on the named
 * fulfillment (default: the latest) and sends the "delivered" email. Marking it again changes nothing.
 */
export async function markDelivered(shopId: string, id: string, conn: Conn, input: { fulfillmentId?: string } = {}) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    if (order.fulfillmentStatus === 'unfulfilled' && !input.fulfillmentId) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Ship the order before marking it delivered')
    }
    const latest = await shipmentFor(tx, id, input.fulfillmentId)
    if (latest.returnedAt) throw new OrderError('INVALID_STATUS_TRANSITION', 'That shipment came back undelivered')
    if (latest.deliveredAt) return order
    await tx.update(fulfillmentsTable).set({ deliveredAt: new Date() }).where(eq(fulfillmentsTable.id, latest.id))
    const updated = await touch(tx, id, {})
    await logEvent(tx, id, 'delivered', 'Delivered to the customer', { fulfillmentId: latest.id })
    await emit(tx, shopId, 'order.delivered', () => getById(shopId, id, tx))
    await orderEvent.run(tx, { shopId, event: 'order.delivered', load: () => getById(shopId, id, tx) })
    return updated
  })
}

/**
 * SoftoChain: the courier brought a shipment back undelivered (return to origin, common with cash on delivery). Its lines count
 * as unshipped again (they can be shipped again, or the order cancelled), and go back into stock when `restock`.
 */
export async function markReturned(
  shopId: string,
  id: string,
  conn: Conn,
  input: { fulfillmentId?: string; restock?: boolean; reason?: string } = {},
) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    if (order.fulfillmentStatus === 'unfulfilled' && !input.fulfillmentId) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Nothing has shipped on this order')
    }
    const shipment = await shipmentFor(tx, id, input.fulfillmentId)
    if (shipment.returnedAt) return order
    if (shipment.deliveredAt) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'That shipment was delivered: create a return instead')
    }
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, id))
    // Shipments from before partial fulfilment carried everything
    const lines = shipment.lines.length
      ? shipment.lines
      : items.map((i) => ({ orderItemId: i.id, quantity: i.fulfilledQuantity }))
    const restock = input.restock ?? true
    for (const line of lines) {
      const item = items.find((i) => i.id === line.orderItemId)
      if (!item || line.quantity < 1) continue
      const back = Math.min(line.quantity, item.fulfilledQuantity)
      item.fulfilledQuantity -= back
      await tx.update(orderItems).set({ fulfilledQuantity: item.fulfilledQuantity }).where(eq(orderItems.id, item.id))
      if (restock && item.variantId && back > 0) await variantService.restock(shopId, item.variantId, back, tx)
    }
    await tx.update(fulfillmentsTable).set({ returnedAt: new Date() }).where(eq(fulfillmentsTable.id, shipment.id))
    const updated = await touch(tx, id, { fulfillmentStatus: fulfillmentStatusOf(items) })
    await logEvent(
      tx,
      id,
      'returned',
      `Courier returned the shipment undelivered${input.reason ? `: ${input.reason}` : ''}${restock ? ' (restocked)' : ''}`,
      { fulfillmentId: shipment.id, lines, restock },
    )
    await emit(tx, shopId, 'order.returned', () => getById(shopId, id, tx))
    await orderEvent.run(tx, { shopId, event: 'order.returned', load: () => getById(shopId, id, tx) })
    return updated
  })
}

export type CancelInput = {
  reason: CancelReason
  restock: boolean
  /** Automatic cancellations: give up (INVALID_STATUS_TRANSITION) when the order was paid since it was picked, instead of refunding it */
  onlyIfUnpaid?: boolean
}

// Shopify-style cancel: unpaid → voided; paid → refunded (manual methods: money goes back outside ShopNex,
// recorded as a refund transaction). Paid through a payments app: the refund transaction stays pending and the
// order paid until the app confirms it (@shopnex/payments sends it a refund session).
// SoftoChain rule: an order with shipped items can't be cancelled (refund the unshipped items, or create a return); once a
// courier brings everything back (markReturned) it can be.
export async function cancel(shopId: string, id: string, input: CancelInput, conn: Conn) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is already cancelled')
    const lineItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, id))
    if (order.fulfillmentStatus !== 'unfulfilled' || lineItems.some((i) => i.fulfilledQuantity > 0)) {
      throw new OrderError(
        'INVALID_STATUS_TRANSITION',
        "Fulfilled orders can't be cancelled: refund the unshipped items or create a return",
      )
    }
    // Unpaid, or paid in part with a gift card only: the buyer never came back to pay the rest
    if (input.onlyIfUnpaid && order.financialStatus !== 'pending' && order.financialStatus !== 'partially_paid') {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'The order is no longer unpaid')
    }
    if (input.restock) {
      for (const item of lineItems) {
        // Units refunded before shipping were restocked (or not) when they were refunded
        const units = item.quantity - item.cancelledQuantity
        if (item.variantId && units > 0) await variantService.restock(shopId, item.variantId, units, tx)
      }
    }
    let financialStatus = order.financialStatus
    if (
      order.financialStatus === 'paid' ||
      order.financialStatus === 'partially_paid' ||
      order.financialStatus === 'partially_refunded'
    ) {
      // Gives back what is still with the shop: earlier partial refunds, sent or on their way, are not repeated
      const money = await moneyOf(tx, id)
      const settled =
        money.left > 0
          ? await recordRefund(tx, shopId, order, money.left)
          : (order.paymentGateway ?? 'manual') === 'manual'
      if (settled) financialStatus = 'refunded'
    } else if (order.financialStatus === 'pending' || order.financialStatus === 'authorized') {
      financialStatus = 'voided'
    }
    const updated = await touch(tx, id, { cancelledAt: new Date(), cancelReason: input.reason, financialStatus })
    await logEvent(tx, id, 'cancelled', `Cancelled (${input.reason})${input.restock ? ', items restocked' : ''}`, {
      reason: input.reason,
      restock: input.restock,
    })
    await emit(tx, shopId, 'order.cancelled', () => getById(shopId, id, tx))
    await orderEvent.run(tx, { shopId, event: 'order.cancelled', load: () => getById(shopId, id, tx) })
    return updated
  })
}

/**
 * A payment that is not a payments app's: gift card money, taken at checkout. Records the sale and moves the order on: paid when
 * `amountCents` covers what is due (the order then reads as paid with a gift card, and no payment is started for it), partially
 * paid otherwise. Runs in the order's transaction.
 */
export async function recordCreditPayment(tx: Conn, shopId: string, id: string, amountCents: number) {
  if (!Number.isInteger(amountCents) || amountCents < 1) {
    throw new OrderError('INVALID_PAYMENT', 'A payment is an amount above zero, in whole cents')
  }
  const order = await lockOrder(tx, shopId, id)
  const money = await moneyOf(tx, id)
  const due = order.totalCents - money.taken
  if (amountCents > due) throw new OrderError('INVALID_PAYMENT', 'That is more than the order has left to pay')
  await tx.insert(orderTransactions).values({
    orderId: id,
    kind: 'sale',
    status: 'success',
    gateway: GIFT_CARD_GATEWAY,
    amountCents,
    currency: order.currency,
  })
  if (amountCents < due) return touch(tx, id, { financialStatus: 'partially_paid' })
  const updated = await touch(tx, id, {
    financialStatus: 'paid',
    // Nothing is left for the method chosen at checkout to take
    ...(money.taken === 0
      ? { paymentGateway: GIFT_CARD_GATEWAY, paymentMethodName: 'Gift card', paymentInstructions: null }
      : {}),
  })
  await emit(tx, shopId, 'order.paid', () => getById(shopId, id, tx))
  await orderEvent.run(tx, { shopId, event: 'order.paid', load: () => getById(shopId, id, tx) })
  return updated
}

/** What is still due on an order: its total minus what has been taken (gift card money included) */
export async function amountDue(tx: Conn, orderId: string, totalCents: number) {
  return Math.max(0, totalCents - (await moneyOf(tx, orderId)).taken)
}

// Refunds go to the gift card first, up to what it paid and has not got back, and the rest to the way the order was paid
async function splitRefund(tx: Conn, orderId: string, amountCents: number) {
  const rows = await tx
    .select({
      kind: orderTransactions.kind,
      cents: sql<number>`coalesce(sum(${orderTransactions.amountCents}), 0)::int`,
    })
    .from(orderTransactions)
    .where(
      and(
        eq(orderTransactions.orderId, orderId),
        eq(orderTransactions.gateway, GIFT_CARD_GATEWAY),
        eq(orderTransactions.status, 'success'),
      ),
    )
    .groupBy(orderTransactions.kind)
  const cents = (kind: string) => rows.find((r) => r.kind === kind)?.cents ?? 0
  const toCard = Math.min(amountCents, Math.max(0, cents('sale') - cents('refund')))
  return { toCard, toGateway: amountCents - toCard }
}

// Records the refund of `amountCents`: the card's part is settled at once (and credited back to the card), the rest follows the
// order's payment method. Returns whether everything is settled, or a part waits for a payments app.
export async function recordRefund(
  tx: Conn,
  shopId: string,
  order: typeof orders.$inferSelect,
  amountCents: number,
): Promise<boolean> {
  const { toCard, toGateway } = await splitRefund(tx, order.id, amountCents)
  if (toCard > 0) {
    await tx.insert(orderTransactions).values({
      orderId: order.id,
      kind: 'refund',
      status: 'success',
      gateway: GIFT_CARD_GATEWAY,
      amountCents: toCard,
      currency: order.currency,
    })
    await orderCreditRefunded.run(tx, { shopId, orderId: order.id, amountCents: toCard })
  }
  let settled = true
  if (toGateway > 0) {
    const manual = (order.paymentGateway ?? 'manual') === 'manual'
    await tx.insert(orderTransactions).values({
      orderId: order.id,
      kind: 'refund',
      status: manual ? 'success' : 'pending',
      gateway: order.paymentGateway ?? 'manual',
      amountCents: toGateway,
      currency: order.currency,
    })
    settled = manual
  }
  // A refund on its way counts: it is already spoken for
  const money = await moneyOf(tx, order.id)
  if (money.taken > 0 && money.refunded + money.refunding >= money.taken) {
    await orderFullyRefunded.run(tx, { shopId, orderId: order.id })
  }
  return settled
}

/**
 * What the shop took for an order and has given back. `left` is what can still be refunded: taken, minus refunds that
 * went through, minus refunds on their way (a pending one is already spoken for).
 */
export async function moneyOf(tx: Conn, orderId: string) {
  const rows = await tx
    .select({
      kind: orderTransactions.kind,
      status: orderTransactions.status,
      cents: sql<number>`coalesce(sum(${orderTransactions.amountCents}), 0)::int`,
    })
    .from(orderTransactions)
    .where(eq(orderTransactions.orderId, orderId))
    .groupBy(orderTransactions.kind, orderTransactions.status)
  const sum = (kind: string[], status: string) =>
    rows.filter((r) => kind.includes(r.kind) && r.status === status).reduce((n, r) => n + r.cents, 0)
  const taken = sum(['sale', 'capture'], 'success')
  const refunded = sum(['refund'], 'success')
  const refunding = sum(['refund'], 'pending')
  return { taken, refunded, refunding, left: Math.max(0, taken - refunded - refunding) }
}

export type RefundInput = {
  /** What goes back, in cents. Omitted with `lines`: the lines' value (their price after discounts, with tax), capped at what is left */
  amountCents?: number
  /** SoftoChain: the items given back, and whether each goes back into stock */
  lines?: RefundLine[]
  note?: string
  author?: string | null
  /** Internal (returns): the units came back after shipping, so none of the line's unshipped units are cancelled */
  shipped?: boolean
}

/**
 * SoftoChain: what refunding `quantity` of each line is worth: its share of the line's price after discounts, plus its tax when
 * taxes are added on top (at the order's tax rate; without tax lines, the order's tax spread over what it charged).
 */
export function refundValue(
  order: Pick<typeof orders.$inferSelect, 'taxesIncluded' | 'taxCents' | 'totalCents'> & {
    taxLines?: { ratePercent: number }[]
  },
  items: Pick<OrderItem, 'id' | 'unitPriceCents' | 'quantity' | 'discountCents'>[],
  lines: OrderLineQuantity[],
) {
  // The rate itself: spreading the tax over the total would dilute it with untaxed shipping
  const ratePercent = (order.taxLines ?? []).reduce((n, t) => n + t.ratePercent, 0)
  const taxFactor =
    order.taxesIncluded || order.taxCents <= 0 || order.totalCents <= order.taxCents
      ? 1
      : ratePercent > 0
        ? 1 + ratePercent / 100
        : 1 + order.taxCents / (order.totalCents - order.taxCents)
  let cents = 0
  for (const line of lines) {
    const item = items.find((i) => i.id === line.orderItemId)
    if (!item || item.quantity <= 0) continue
    const net = item.unitPriceCents * item.quantity - item.discountCents
    cents += (net * line.quantity) / item.quantity
  }
  return Math.round(cents * taxFactor)
}

/**
 * Gives back money and/or items. Items: each refunded unit leaves the order (unshipped units first: they will never ship) and goes
 * back into stock when its line says `restock`. Money: manual payment methods are recorded as refunded at once (staff send it back
 * themselves); paid through a payments app, a pending refund is booked and the order's payment status changes when the app
 * confirms (@shopnex/payments sends it). An unpaid order (cash on delivery) can refund items for 0.
 */
export async function refund(shopId: string, id: string, input: RefundInput, conn: Conn) {
  const hasLines = !!input.lines?.length
  if (
    input.amountCents !== undefined &&
    (!Number.isInteger(input.amountCents) || input.amountCents < 0 || (!hasLines && input.amountCents === 0))
  ) {
    throw new OrderError('INVALID_REFUND', 'Refund an amount above zero, in whole cents')
  }
  if (!hasLines && input.amountCents === undefined) {
    throw new OrderError('INVALID_REFUND', 'Refund an amount above zero, in whole cents')
  }
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    const money = await moneyOf(tx, id)
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, id))
    const wanted = hasLines ? mergeLines(input.lines!, items) : []
    for (const w of wanted) {
      const left = w.item.quantity - w.item.refundedQuantity
      if (w.quantity > left) {
        throw new OrderError('INVALID_REFUND', `Only ${left} of "${w.item.title}" can still be refunded`, {
          orderItemId: w.orderItemId,
          refundable: left,
        })
      }
    }
    const amountCents = input.amountCents ?? Math.min(refundValue(order, items, wanted), money.left)
    if (amountCents > 0 && money.left <= 0) throw new OrderError('INVALID_REFUND', 'Nothing is left to refund on this order')
    if (amountCents > money.left) {
      throw new OrderError(
        'INVALID_REFUND',
        `At most ${formatMoney({ amountMinor: money.left, currencyCode: order.currency })} can be refunded`,
      )
    }
    if (!hasLines && amountCents <= 0) throw new OrderError('INVALID_REFUND', 'Nothing is left to refund on this order')

    const lines: RefundLine[] = []
    for (const w of wanted) {
      const restock = input.lines!.some((l) => l.orderItemId === w.orderItemId && l.restock)
      const unshipped = input.shipped ? 0 : Math.min(w.quantity, fulfillable(w.item))
      w.item.cancelledQuantity += unshipped
      w.item.refundedQuantity += w.quantity
      await tx
        .update(orderItems)
        .set({ cancelledQuantity: w.item.cancelledQuantity, refundedQuantity: w.item.refundedQuantity })
        .where(eq(orderItems.id, w.orderItemId))
      if (restock && w.item.variantId) await variantService.restock(shopId, w.item.variantId, w.quantity, tx)
      lines.push({ orderItemId: w.orderItemId, quantity: w.quantity, restock })
    }
    await tx.insert(orderRefunds).values({ orderId: id, amountCents, lines, note: input.note?.trim() || null })
    const settled = amountCents > 0 ? await recordRefund(tx, shopId, order, amountCents) : true
    const patch: Partial<typeof orders.$inferInsert> = {}
    if (amountCents > 0 && settled) {
      patch.financialStatus = money.refunded + amountCents >= money.taken ? 'refunded' : 'partially_refunded'
    }
    if (hasLines && !order.cancelledAt) patch.fulfillmentStatus = fulfillmentStatusOf(items)
    if (!hasLines && !settled) return order
    const updated = await touch(tx, id, patch)
    const units = lines.reduce((n, l) => n + l.quantity, 0)
    await logEvent(
      tx,
      id,
      'refunded',
      `Refunded ${formatMoney({ amountMinor: amountCents, currencyCode: order.currency })}${
        units ? ` for ${units} item${units === 1 ? '' : 's'}` : ''
      }${lines.some((l) => l.restock) ? ' (restocked)' : ''}${settled ? '' : ' (waiting for the payment app)'}`,
      { amountCents, lines, note: input.note ?? null },
      input.author ?? null,
    )
    await emit(tx, shopId, 'order.refunded', () => getById(shopId, id, tx))
    // The customer hears about a refund that went through (an app's pending one: when the app confirms it)
    if (amountCents > 0 && settled) {
      await orderEvent.run(tx, { shopId, event: 'order.refunded', load: () => getById(shopId, id, tx) })
    }
    return updated
  })
}
