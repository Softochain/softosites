// SoftoChain order lifecycle beyond placing and paying: editing an order, customer returns, tags, staff notes, risk flags and
// bulk actions. Business logic only (no HTTP). Every query is scoped by shopId.
import { and, desc, eq, inArray } from 'drizzle-orm'
import { variantService } from '@shopnex/catalog'
import { shops } from '@shopnex/core/schema'
import { type Conn } from '@shopnex/db'
import { calculate, taxService } from '@shopnex/pricing'
import { formatMoney } from '@shopnex/storefront-sdk/money'
import { emit } from '@shopnex/webhooks'
import { OrderError } from './orders.errors'
import { orderEvent } from './orders.hooks'
import {
  checkLowStock,
  create,
  fulfill,
  type FulfillInput,
  fulfillmentStatusOf,
  getById,
  lockOrder,
  logEvent,
  mergeLines,
  moneyOf,
  normalizeTags,
  type OrderLineInput,
  refund,
  refundValue,
  touch,
} from './orders'
import {
  type OrderLineQuantity,
  orderItems,
  orderRefunds,
  orderReturns,
  orders,
  orderShippingLines,
  orderTransactions,
  type ReturnStatus,
  type RiskLevel,
} from './orders.schema'

// ---------------------------------------------------------------------------------------------------------------------
// Editing (Shopify order editing): add items, change quantities, remove items, change shipping; totals are worked out again

export type EditOrderInput = {
  /** New lines, priced from the catalog now (no discount is applied to them) */
  add?: { variantId: string; quantity: number }[]
  /** New quantity for existing lines; 0 removes the line. A line can't go below what shipped or was refunded. */
  quantities?: OrderLineQuantity[]
  /** Replaces the shipping (null removes it); omitted keeps it */
  shipping?: { title: string; priceCents: number } | null
  /** Removed units go back into stock (default true) */
  restock?: boolean
  /** Why: shown on the timeline */
  reason?: string
  author?: string | null
}

export async function edit(shopId: string, id: string, input: EditOrderInput, conn: Conn) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, id))
    const restock = input.restock ?? true
    const changes: string[] = []

    for (const change of input.quantities ?? []) {
      const item = items.find((i) => i.id === change.orderItemId)
      if (!item) throw new OrderError('ORDER_NOT_FOUND', `Line ${change.orderItemId} is not on this order`)
      if (!Number.isInteger(change.quantity) || change.quantity < 0) {
        throw new OrderError('INVALID_STATUS_TRANSITION', 'A quantity is a whole number, 0 or more')
      }
      const floor = Math.max(item.fulfilledQuantity + item.cancelledQuantity, item.refundedQuantity)
      if (change.quantity < floor) {
        throw new OrderError(
          'INVALID_STATUS_TRANSITION',
          `"${item.title}" can't go below ${floor}: that many shipped or were refunded`,
          { orderItemId: item.id },
        )
      }
      const diff = change.quantity - item.quantity
      if (diff === 0) continue
      if (diff > 0 && item.variantId) {
        if (!(await variantService.reserveStock(shopId, item.variantId, diff, tx))) {
          throw new OrderError('OUT_OF_STOCK', `Not enough stock for "${item.title}"`, { variantId: item.variantId })
        }
        await checkLowStock(tx, shopId, item.variantId, diff)
      }
      if (diff < 0 && restock && item.variantId) await variantService.restock(shopId, item.variantId, -diff, tx)
      // The line keeps its discount per unit
      const discountCents = item.quantity > 0 ? Math.round((item.discountCents * change.quantity) / item.quantity) : 0
      changes.push(
        change.quantity === 0
          ? `Removed ${item.quantity} × ${item.title}`
          : `${item.title}: quantity ${item.quantity} → ${change.quantity}`,
      )
      if (change.quantity === 0) {
        await tx.delete(orderItems).where(eq(orderItems.id, item.id))
        items.splice(items.indexOf(item), 1)
      } else {
        await tx.update(orderItems).set({ quantity: change.quantity, discountCents }).where(eq(orderItems.id, item.id))
        Object.assign(item, { quantity: change.quantity, discountCents })
      }
    }

    if (input.add?.length) {
      const rows = await variantService.getManyByIds(
        shopId,
        input.add.map((a) => a.variantId),
        tx,
      )
      for (const add of input.add) {
        if (!Number.isInteger(add.quantity) || add.quantity < 1) {
          throw new OrderError('INVALID_STATUS_TRANSITION', 'Each new line needs a quantity of at least 1')
        }
        const row = rows.find((r) => r.variant.id === add.variantId)
        if (!row) {
          throw new OrderError('VARIANT_NOT_FOUND', `Variant not found: ${add.variantId}`, { variantIds: [add.variantId] })
        }
        if (!(await variantService.reserveStock(shopId, add.variantId, add.quantity, tx))) {
          throw new OrderError('OUT_OF_STOCK', `Not enough stock for "${row.productTitle}"`, {
            variantId: add.variantId,
            available: row.variant.inventoryQuantity ?? 0,
          })
        }
        await checkLowStock(tx, shopId, add.variantId, add.quantity)
        const [line] = await tx
          .insert(orderItems)
          .values({
            orderId: id,
            productId: row.variant.productId,
            variantId: row.variant.id,
            title: row.productTitle,
            variantTitle: row.variant.optionsKey === '' ? null : row.variant.title,
            sku: row.variant.sku,
            vendor: row.productVendor || null,
            imageUrl: row.imageUrl,
            unitPriceCents: row.variant.priceCents,
            quantity: add.quantity,
            discountCents: 0,
          })
          .returning()
        items.push(line!)
        changes.push(`Added ${add.quantity} × ${row.productTitle}`)
      }
    }

    let shippingLines = await tx.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, id))
    if (input.shipping !== undefined) {
      const before = shippingLines.reduce((n, l) => n + l.priceCents, 0)
      const same =
        input.shipping &&
        shippingLines.length === 1 &&
        shippingLines[0]!.title === input.shipping.title &&
        shippingLines[0]!.priceCents === input.shipping.priceCents
      if (!same) {
        if (input.shipping && (!Number.isInteger(input.shipping.priceCents) || input.shipping.priceCents < 0)) {
          throw new OrderError('INVALID_STATUS_TRANSITION', 'Shipping is a whole number of cents, 0 or more')
        }
        await tx.delete(orderShippingLines).where(eq(orderShippingLines.orderId, id))
        shippingLines = input.shipping
          ? await tx
              .insert(orderShippingLines)
              .values({ orderId: id, title: input.shipping.title, code: null, priceCents: input.shipping.priceCents })
              .returning()
          : []
        const money = (cents: number) => formatMoney({ amountMinor: cents, currencyCode: order.currency })
        changes.push(
          input.shipping
            ? `Shipping: ${money(before)} → ${input.shipping.title} ${money(input.shipping.priceCents)}`
            : 'Shipping removed',
        )
      }
    }

    if (!changes.length) return order
    if (!items.length) throw new OrderError('EMPTY_ORDER', 'An order keeps at least one item (cancel it instead)')

    // Totals again: line discounts as kept above, tax at the rate for the shipping address
    const subtotalCents = items.reduce((n, i) => n + i.unitPriceCents * i.quantity, 0)
    const shippingCents = shippingLines.reduce((n, l) => n + l.priceCents, 0)
    const shippingDiscountCents = shippingLines.reduce((n, l) => n + l.discountCents, 0)
    const lineDiscountCents = items.reduce((n, i) => n + i.discountCents, 0)
    const [shop] = await tx.select({ taxShipping: shops.taxShipping }).from(shops).where(eq(shops.id, shopId))
    const taxRate = await taxService.rateForAddress(shopId, order.shippingAddress ?? undefined, tx)
    const totals = calculate({
      lines: items.map((i) => i.unitPriceCents * i.quantity - i.discountCents),
      shippingCents: shippingCents - shippingDiscountCents,
      taxRate,
      taxesIncluded: order.taxesIncluded,
      taxShipping: shop?.taxShipping ?? false,
    })
    const discountCents = lineDiscountCents + shippingDiscountCents
    const totalCents = subtotalCents + shippingCents - discountCents + (order.taxesIncluded ? 0 : totals.taxCents)

    const money = await moneyOf(tx, id)
    const kept = money.taken - money.refunded
    let financialStatus = order.financialStatus
    if (financialStatus === 'paid' || financialStatus === 'partially_paid') {
      financialStatus = kept >= totalCents ? 'paid' : 'partially_paid'
    }
    const updated = await touch(tx, id, {
      subtotalCents,
      shippingCents,
      discountCents,
      taxCents: totals.taxCents,
      taxLines: totals.taxLines,
      totalCents,
      financialStatus,
      fulfillmentStatus: fulfillmentStatusOf(items),
    })
    await logEvent(
      tx,
      id,
      'edited',
      `Order edited${input.reason ? `: ${input.reason}` : ''}`,
      { changes, totalBeforeCents: order.totalCents, totalAfterCents: totalCents, balanceCents: totalCents - kept },
      input.author ?? null,
    )
    await emit(tx, shopId, 'order.updated', () => getById(shopId, id, tx))
    return updated
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Tags, staff notes, risk

export async function setTags(shopId: string, id: string, tags: string[], conn: Conn, author: string | null = null) {
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, id)
    const next = normalizeTags(tags)
    const updated = await touch(tx, id, { tags: next })
    const added = next.filter((t) => !order.tags.includes(t))
    const removed = order.tags.filter((t) => !next.includes(t))
    if (added.length || removed.length) {
      await logEvent(
        tx,
        id,
        'tags',
        [added.length ? `Tagged ${added.join(', ')}` : '', removed.length ? `Untagged ${removed.join(', ')}` : '']
          .filter(Boolean)
          .join('; '),
        { added, removed },
        author,
      )
      await emit(tx, shopId, 'order.updated', () => getById(shopId, id, tx))
    }
    return updated
  })
}

/** A staff comment on the order's timeline (Shopify timeline comment) */
export async function addNote(shopId: string, id: string, message: string, conn: Conn, author: string | null = null) {
  const text = message.trim()
  if (!text) throw new OrderError('INVALID_STATUS_TRANSITION', 'Write something')
  return conn.transaction(async (tx) => {
    await lockOrder(tx, shopId, id)
    await logEvent(tx, id, 'note', text.slice(0, 5000), {}, author)
    await touch(tx, id, {})
    return (await getById(shopId, id, tx))!
  })
}

export type RiskInput = { riskLevel: RiskLevel | null; riskReasons?: string[]; cod?: boolean }

/** SoftoChain: fraud / delivery risk and cash on delivery, set by a risk check (WS-2) or staff */
export async function setRisk(shopId: string, id: string, input: RiskInput, conn: Conn, author: string | null = null) {
  return conn.transaction(async (tx) => {
    await lockOrder(tx, shopId, id)
    const reasons = (input.riskReasons ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 20)
    const updated = await touch(tx, id, {
      riskLevel: input.riskLevel,
      riskReasons: reasons,
      ...(input.cod === undefined ? {} : { cod: input.cod }),
    })
    await logEvent(
      tx,
      id,
      'risk',
      input.riskLevel ? `Risk: ${input.riskLevel}${reasons.length ? ` (${reasons.join('; ')})` : ''}` : 'Risk cleared',
      { riskLevel: input.riskLevel, riskReasons: reasons, cod: input.cod },
      author,
    )
    await emit(tx, shopId, 'order.updated', () => getById(shopId, id, tx))
    return updated
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Customer returns: requested → approved → received → refunded | exchanged (requested/approved → rejected)

const OPEN_RETURN: ReturnStatus[] = ['requested', 'approved', 'received']

async function lockReturn(tx: Conn, shopId: string, orderId: string, returnId: string) {
  const order = await lockOrder(tx, shopId, orderId)
  const [row] = await tx
    .select()
    .from(orderReturns)
    .where(and(eq(orderReturns.id, returnId), eq(orderReturns.orderId, orderId)))
    .for('update')
  if (!row) throw new OrderError('RETURN_NOT_FOUND', 'Return not found on this order')
  return { order, ret: row }
}

function expect(ret: { status: ReturnStatus }, allowed: ReturnStatus[], step: string) {
  if (!allowed.includes(ret.status)) {
    throw new OrderError('INVALID_STATUS_TRANSITION', `A ${ret.status} return can't be ${step}`)
  }
}

const unitsOf = (lines: OrderLineQuantity[]) => lines.reduce((n, l) => n + l.quantity, 0)

export async function requestReturn(
  shopId: string,
  orderId: string,
  input: { lines: OrderLineQuantity[]; reason?: string; note?: string; author?: string | null },
  conn: Conn,
) {
  if (!input.lines.length) throw new OrderError('INVALID_STATUS_TRANSITION', 'Choose the items to return')
  return conn.transaction(async (tx) => {
    const order = await lockOrder(tx, shopId, orderId)
    if (order.cancelledAt) throw new OrderError('ORDER_CANCELLED', 'Order is cancelled')
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId))
    const open = await tx
      .select()
      .from(orderReturns)
      .where(and(eq(orderReturns.orderId, orderId), inArray(orderReturns.status, OPEN_RETURN)))
    const lines = mergeLines(input.lines, items)
    for (const l of lines) {
      const pending = open.flatMap((r) => r.lines).filter((x) => x.orderItemId === l.orderItemId)
      // Shipped, minus shipped units already refunded, minus units in returns still open
      const returnable =
        l.item.fulfilledQuantity - (l.item.refundedQuantity - l.item.cancelledQuantity) - unitsOf(pending)
      if (l.quantity > returnable) {
        throw new OrderError(
          'INVALID_STATUS_TRANSITION',
          `Only ${Math.max(0, returnable)} of "${l.item.title}" can be returned (it must have shipped)`,
          { orderItemId: l.orderItemId, returnable: Math.max(0, returnable) },
        )
      }
    }
    const [ret] = await tx
      .insert(orderReturns)
      .values({
        orderId,
        lines: lines.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })),
        reason: input.reason?.trim() || null,
        note: input.note?.trim() || null,
      })
      .returning()
    await logEvent(
      tx,
      orderId,
      'return',
      `Return requested for ${unitsOf(ret!.lines)} item(s)${ret!.reason ? `: ${ret!.reason}` : ''}`,
      { returnId: ret!.id, status: 'requested' },
      input.author ?? null,
    )
    await touch(tx, orderId, {})
    return ret!
  })
}

async function moveReturn(
  shopId: string,
  orderId: string,
  returnId: string,
  conn: Conn,
  allowed: ReturnStatus[],
  status: ReturnStatus,
  step: string,
  note?: string,
  author: string | null = null,
) {
  return conn.transaction(async (tx) => {
    const { ret } = await lockReturn(tx, shopId, orderId, returnId)
    expect(ret, allowed, step)
    const [updated] = await tx
      .update(orderReturns)
      .set({ status, note: note?.trim() || ret.note, updatedAt: new Date() })
      .where(eq(orderReturns.id, returnId))
      .returning()
    await logEvent(tx, orderId, 'return', `Return ${status}${note ? `: ${note}` : ''}`, { returnId, status }, author)
    await touch(tx, orderId, {})
    return updated!
  })
}

export const approveReturn = (shopId: string, orderId: string, returnId: string, conn: Conn, author?: string | null) =>
  moveReturn(shopId, orderId, returnId, conn, ['requested'], 'approved', 'approved', undefined, author ?? null)

export const rejectReturn = (
  shopId: string,
  orderId: string,
  returnId: string,
  conn: Conn,
  note?: string,
  author?: string | null,
) => moveReturn(shopId, orderId, returnId, conn, ['requested', 'approved'], 'rejected', 'rejected', note, author ?? null)

/** The parcel came back to the shop: its items go back into stock when `restock` (default true) */
export async function receiveReturn(
  shopId: string,
  orderId: string,
  returnId: string,
  input: { restock?: boolean; author?: string | null },
  conn: Conn,
) {
  return conn.transaction(async (tx) => {
    const { ret } = await lockReturn(tx, shopId, orderId, returnId)
    expect(ret, ['approved'], 'received (approve it first)')
    const restock = input.restock ?? true
    if (restock) {
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId))
      for (const l of ret.lines) {
        const item = items.find((i) => i.id === l.orderItemId)
        if (item?.variantId) await variantService.restock(shopId, item.variantId, l.quantity, tx)
      }
    }
    const [updated] = await tx
      .update(orderReturns)
      .set({ status: 'received', restocked: restock, updatedAt: new Date() })
      .where(eq(orderReturns.id, returnId))
      .returning()
    await logEvent(
      tx,
      orderId,
      'return',
      `Return received${restock ? ', items restocked' : ''}`,
      { returnId, status: 'received', restock },
      input.author ?? null,
    )
    await touch(tx, orderId, {})
    await emit(tx, shopId, 'order.returned', () => getById(shopId, orderId, tx))
    await orderEvent.run(tx, { shopId, event: 'order.returned', load: () => getById(shopId, orderId, tx) })
    return updated!
  })
}

export type ResolveReturnInput =
  /** Money back for the returned items: `amountCents` or, omitted, their value (capped at what is left to refund) */
  | { resolution: 'refund'; amountCents?: number; note?: string; author?: string | null }
  /** A new order for the replacement items, paid with the returned items' value (the customer pays any difference) */
  | { resolution: 'exchange'; items: OrderLineInput[]; note?: string; author?: string | null }

export async function resolveReturn(
  shopId: string,
  orderId: string,
  returnId: string,
  input: ResolveReturnInput,
  conn: Conn,
) {
  return conn.transaction(async (tx) => {
    const { order, ret } = await lockReturn(tx, shopId, orderId, returnId)
    expect(ret, ['received'], input.resolution === 'refund' ? 'refunded (receive it first)' : 'exchanged (receive it first)')
    // The returned units leave the order (stock was handled when the parcel was received)
    const lines = ret.lines.map((l) => ({ ...l, restock: false }))
    if (input.resolution === 'refund') {
      await refund(
        shopId,
        orderId,
        { lines, amountCents: input.amountCents, note: input.note, author: input.author, shipped: true },
        tx,
      )
      const [latest] = await tx
        .select({ id: orderRefunds.id })
        .from(orderRefunds)
        .where(eq(orderRefunds.orderId, orderId))
        .orderBy(desc(orderRefunds.createdAt))
        .limit(1)
      const [updated] = await tx
        .update(orderReturns)
        .set({ status: 'refunded', refundId: latest?.id ?? null, updatedAt: new Date() })
        .where(eq(orderReturns.id, returnId))
        .returning()
      return updated!
    }
    if (!input.items.length) throw new OrderError('EMPTY_ORDER', 'Choose the replacement items')
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId))
    const credit = refundValue(order, items, ret.lines)
    const replacement = await create(
      shopId,
      {
        items: input.items,
        ...(order.customerId ? { customerId: order.customerId } : { email: order.email }),
        phone: order.phone ?? undefined,
        shippingAddress: order.shippingAddress ?? undefined,
        billingAddress: order.billingAddress ?? undefined,
        payment: { gateway: 'manual', name: 'Exchange', instructions: null },
        note: `Exchange for #${order.orderNumber}${input.note ? `\n${input.note}` : ''}`,
        cod: order.cod,
        tags: ['exchange'],
        channelId: order.channelId,
      },
      tx,
    )
    const applied = Math.min(credit, replacement.totalCents)
    if (applied > 0) {
      await tx.insert(orderTransactions).values({
        orderId: replacement.id,
        kind: 'sale',
        status: 'success',
        gateway: 'exchange',
        amountCents: applied,
        currency: replacement.currency,
      })
      await touch(tx, replacement.id, { financialStatus: applied >= replacement.totalCents ? 'paid' : 'partially_paid' })
    }
    await refund(
      shopId,
      orderId,
      { lines, amountCents: 0, note: `Exchanged for #${replacement.orderNumber}`, author: input.author, shipped: true },
      tx,
    )
    await logEvent(
      tx,
      orderId,
      'return',
      `Return exchanged: new order #${replacement.orderNumber}`,
      { returnId, status: 'exchanged', exchangeOrderId: replacement.id, creditCents: applied },
      input.author ?? null,
    )
    const [updated] = await tx
      .update(orderReturns)
      .set({ status: 'exchanged', exchangeOrderId: replacement.id, updatedAt: new Date() })
      .where(eq(orderReturns.id, returnId))
      .returning()
    return updated!
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Bulk

/** Ships everything left on each order (one fulfillment each); an order that can't ship is reported, the rest go ahead */
export async function fulfillMany(shopId: string, ids: string[], conn: Conn, tracking: Omit<FulfillInput, 'lines'> = {}) {
  const fulfilled: string[] = []
  const failed: { id: string; message: string }[] = []
  for (const id of ids) {
    try {
      await fulfill(shopId, id, conn, tracking)
      fulfilled.push(id)
    } catch (e) {
      failed.push({ id, message: e instanceof Error ? e.message : String(e) })
    }
  }
  return { fulfilled, failed }
}

/** The orders of this shop among `ids`, in the order asked, as getById reads them (for documents) */
export async function getMany(shopId: string, ids: string[], conn: Conn) {
  const mine = await conn
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), inArray(orders.id, ids)))
  const found = new Set(mine.map((r) => r.id))
  const out = []
  for (const id of ids) if (found.has(id)) out.push((await getById(shopId, id, conn))!)
  return out
}
