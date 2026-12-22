// SoftoChain draft orders (Shopify DraftOrder): staff put an order together for a buyer who called, chatted or messaged on
// Facebook, send them an invoice link, and it becomes a real order when the buyer confirms it or staff complete it.
// Business logic only; every query is scoped by shopId except the lookup by the secret invoice token.
import { randomBytes } from 'node:crypto'
import { and, count, desc, eq, type SQL } from 'drizzle-orm'
import { variantService } from '@shopnex/catalog'
import { shops } from '@shopnex/core/schema'
import { all, type Conn } from '@shopnex/db'
import { OrderError } from './orders.errors'
import { create, markAsPaid, normalizeTags, shippingPrice } from './orders'
import {
  type DraftLine,
  type DraftOrder,
  type DraftOrderStatus,
  type DraftShipping,
  draftOrders,
  type MailingAddress,
} from './orders.schema'

export type DraftInput = {
  lines: DraftLine[]
  customerId?: string | null
  email?: string | null
  name?: string | null
  phone?: string | null
  shippingAddress?: MailingAddress | null
  shipping?: DraftShipping | null
  discountCode?: string | null
  note?: string | null
  tags?: string[]
  cod?: boolean
}

const clean = (input: Partial<DraftInput>) => ({
  ...(input.lines ? { lines: input.lines.filter((l) => l.quantity > 0) } : {}),
  ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
  ...(input.email !== undefined ? { email: input.email?.trim().toLowerCase() || null } : {}),
  ...(input.name !== undefined ? { name: input.name?.trim() || null } : {}),
  ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
  ...(input.shippingAddress !== undefined ? { shippingAddress: input.shippingAddress } : {}),
  ...(input.shipping !== undefined ? { shipping: input.shipping } : {}),
  ...(input.discountCode !== undefined ? { discountCode: input.discountCode?.trim() || null } : {}),
  ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
  ...(input.tags !== undefined ? { tags: normalizeTags(input.tags) } : {}),
  ...(input.cod !== undefined ? { cod: input.cod } : {}),
})

async function checkLines(shopId: string, lines: DraftLine[], conn: Conn) {
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) {
      throw new OrderError('INVALID_STATUS_TRANSITION', 'Each line needs a quantity of at least 1')
    }
  }
  const ids = [...new Set(lines.map((l) => l.variantId))]
  const found = await variantService.getManyByIds(shopId, ids, conn)
  const missing = ids.filter((id) => !found.some((r) => r.variant.id === id))
  if (missing.length) {
    throw new OrderError('VARIANT_NOT_FOUND', `Variants not found: ${missing.join(', ')}`, { variantIds: missing })
  }
}

export async function createDraft(shopId: string, input: DraftInput, conn: Conn) {
  await checkLines(shopId, input.lines, conn)
  const [row] = await conn
    .insert(draftOrders)
    .values({ shopId, ...clean(input) })
    .returning()
  return row!
}

async function mine(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(draftOrders)
    .where(and(eq(draftOrders.shopId, shopId), eq(draftOrders.id, id)))
  if (!row) throw new OrderError('DRAFT_NOT_FOUND', 'Draft order not found')
  return row
}

export async function updateDraft(shopId: string, id: string, input: Partial<DraftInput>, conn: Conn) {
  const draft = await mine(shopId, id, conn)
  if (draft.status === 'completed') throw new OrderError('INVALID_STATUS_TRANSITION', 'This draft is already an order')
  if (input.lines) await checkLines(shopId, input.lines, conn)
  const [row] = await conn
    .update(draftOrders)
    .set({ ...clean(input), updatedAt: new Date() })
    .where(eq(draftOrders.id, id))
    .returning()
  return row!
}

export async function deleteDraft(shopId: string, id: string, conn: Conn) {
  const draft = await mine(shopId, id, conn)
  if (draft.status === 'completed') throw new OrderError('INVALID_STATUS_TRANSITION', 'This draft is already an order')
  await conn.delete(draftOrders).where(eq(draftOrders.id, id))
  return true
}

export async function listDrafts(
  shopId: string,
  opts: { limit: number; offset: number; status?: DraftOrderStatus },
  conn: Conn,
) {
  const filters: SQL[] = [eq(draftOrders.shopId, shopId)]
  if (opts.status) filters.push(eq(draftOrders.status, opts.status))
  const where = and(...filters)
  const [items, [counted]] = await all(conn, [
    () =>
      conn.select().from(draftOrders).where(where).orderBy(desc(draftOrders.createdAt)).limit(opts.limit).offset(opts.offset),
    () => conn.select({ total: count() }).from(draftOrders).where(where),
  ])
  return { items, total: counted?.total ?? 0 }
}

/** The draft with its lines priced from the catalog now (what the invoice shows); discount and tax are worked out on completion */
export async function preview(shopId: string, draft: DraftOrder, conn: Conn) {
  const rows = await variantService.getManyByIds(
    shopId,
    draft.lines.map((l) => l.variantId),
    conn,
  )
  const [shop] = await conn
    .select({ name: shops.name, currency: shops.currency })
    .from(shops)
    .where(eq(shops.id, shopId))
  const lines = draft.lines.flatMap((l) => {
    const row = rows.find((r) => r.variant.id === l.variantId)
    if (!row) return []
    return [
      {
        variantId: l.variantId,
        title: row.productTitle,
        variantTitle: row.variant.optionsKey === '' ? null : row.variant.title,
        sku: row.variant.sku,
        imageUrl: row.imageUrl,
        unitPriceCents: row.variant.priceCents,
        quantity: l.quantity,
        available: row.variant.inventoryQuantity,
      },
    ]
  })
  const subtotalCents = lines.reduce((n, l) => n + l.unitPriceCents * l.quantity, 0)
  const shippingCents = draft.shipping ? shippingPrice({ ...draft.shipping, freeAboveCents: null }, subtotalCents) : 0
  return {
    ...draft,
    shopName: shop?.name ?? '',
    currency: shop?.currency ?? 'USD',
    items: lines,
    subtotalCents,
    shippingCents,
    estimatedTotalCents: subtotalCents + shippingCents,
  }
}

export async function getDraft(shopId: string, id: string, conn: Conn) {
  return preview(shopId, await mine(shopId, id, conn), conn)
}

/** Makes (or keeps) the secret invoice link; the buyer opens /invoice/{token} to see and confirm the order */
export async function sendInvoice(shopId: string, id: string, conn: Conn) {
  const draft = await mine(shopId, id, conn)
  if (draft.status === 'completed') throw new OrderError('INVALID_STATUS_TRANSITION', 'This draft is already an order')
  if (!draft.lines.length) throw new OrderError('EMPTY_ORDER', 'Add items before sending the invoice')
  const token = draft.invoiceToken ?? randomBytes(24).toString('base64url')
  const [row] = await conn
    .update(draftOrders)
    .set({ invoiceToken: token, status: 'invoice_sent', updatedAt: new Date() })
    .where(eq(draftOrders.id, id))
    .returning()
  return { draft: row!, token, path: `/invoice/${token}` }
}

/**
 * Turns the draft into an order (stock is taken, the discount applied, tax worked out, emails sent as for any order).
 * `markAsPaid`: staff already have the money. The buyer's details from the invoice page fill in what the draft lacks.
 */
export async function completeDraft(
  shopId: string,
  id: string,
  opts: { markAsPaid?: boolean; buyer?: { name?: string; phone?: string; email?: string; shippingAddress?: MailingAddress } },
  conn: Conn,
) {
  return conn.transaction(async (tx) => {
    const [draft] = await tx
      .select()
      .from(draftOrders)
      .where(and(eq(draftOrders.shopId, shopId), eq(draftOrders.id, id)))
      .for('update')
    if (!draft) throw new OrderError('DRAFT_NOT_FOUND', 'Draft order not found')
    if (draft.status === 'completed') throw new OrderError('INVALID_STATUS_TRANSITION', 'This draft is already an order')
    if (!draft.lines.length) throw new OrderError('EMPTY_ORDER', 'Draft order has no items')
    const email = draft.email ?? opts.buyer?.email?.trim().toLowerCase()
    if (!draft.customerId && !email) {
      throw new OrderError('CUSTOMER_NOT_FOUND', 'Add a customer or an email to the draft first')
    }
    const order = await create(
      shopId,
      {
        items: draft.lines,
        ...(draft.customerId ? { customerId: draft.customerId } : { email: email! }),
        name: draft.name ?? opts.buyer?.name,
        phone: draft.phone ?? opts.buyer?.phone,
        shippingAddress: draft.shippingAddress ?? opts.buyer?.shippingAddress,
        shipping: draft.shipping ? { ...draft.shipping, code: null, freeAboveCents: null } : undefined,
        payment: draft.cod
          ? { gateway: 'manual', name: 'Cash on delivery', instructions: null }
          : { gateway: 'manual', name: 'Manual payment', instructions: null },
        discountCode: draft.discountCode ?? undefined,
        note: draft.note ?? undefined,
        cod: draft.cod,
        tags: [...draft.tags, 'draft'],
      },
      tx,
    )
    if (opts.markAsPaid) await markAsPaid(shopId, order.id, tx)
    const [row] = await tx
      .update(draftOrders)
      .set({ status: 'completed', orderId: order.id, updatedAt: new Date() })
      .where(eq(draftOrders.id, id))
      .returning()
    return { draft: row!, order }
  })
}

/** Public: the draft behind an invoice link (null when the link is wrong) */
export async function findByToken(token: string, conn: Conn) {
  if (!/^[\w-]{20,64}$/.test(token)) return null
  const [draft] = await conn.select().from(draftOrders).where(eq(draftOrders.invoiceToken, token))
  if (!draft) return null
  return preview(draft.shopId, draft, conn)
}

/** Public: the buyer confirms the order from the invoice link */
export async function completeByToken(
  token: string,
  buyer: { name?: string; phone?: string; email?: string; shippingAddress?: MailingAddress },
  conn: Conn,
) {
  const draft = await findByToken(token, conn)
  if (!draft) throw new OrderError('DRAFT_NOT_FOUND', 'This invoice link is not valid')
  if (draft.status === 'completed') throw new OrderError('INVALID_STATUS_TRANSITION', 'This invoice was already confirmed')
  return completeDraft(draft.shopId, draft.id, { buyer }, conn)
}
