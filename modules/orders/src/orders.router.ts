import { db } from '@shopnex/db'
import type { Conn } from '@shopnex/db'
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { createProcedures, pagination } from '@shopnex/rpc'
import {
  analyticsOverviewOutput,
  documentOutput,
  draftDetailOutput,
  draftInput,
  draftOutput,
  editOrderInput,
  orderReturnOutput,
  resolveReturnInput,
  returnLinesInput,
  riskInput,
  fulfillOrderInput,
  orderCreatedOutput,
  orderDetailOutput,
  orderListItemOutput,
  orderOutput,
} from './orders.contract'
import { DRAFT_ORDER_STATUSES, FINANCIAL_STATUSES, FULFILLMENT_STATUSES, RISK_LEVELS } from './orders.schema'
import * as orderService from './orders'
import * as orderAnalytics from './analytics'
import * as orderOps from './order-ops'
import * as drafts from './drafts'
import * as posService from './pos'
import { POS_TENDER_METHODS } from './pos-math'
import { brandingFor, renderDocumentsPdf } from './documents'
import { reportRoutes } from './reports.router'
import { customFieldUpdates } from '@shopnex/custom-fields/contract'

const { scoped, pub } = createProcedures()

/** Who made the change, for the timeline: the staff member's email; API tokens and apps stay anonymous */
const authorOf = (context: object): string | null => {
  const user = (context as { user?: { email?: string } }).user
  return user?.email ?? null
}
const countOutput = z.number().int()

const id = z.object({ id: z.uuid() })

const read = scoped('read_orders')
const write = scoped('write_orders')

const importedAddress = z.object({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  company: z.string().nullable(),
  address1: z.string(),
  address2: z.string().nullable(),
  city: z.string(),
  province: z.string().nullable(),
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  zip: z.string().nullable(),
  phone: z.string().nullable(),
})

const importedOrder = z.object({
  sourceOrderName: z.string().trim().min(1).max(100),
  email: z.email(),
  name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  financialStatus: z.enum(FINANCIAL_STATUSES),
  fulfillmentStatus: z.enum(FULFILLMENT_STATUSES),
  cancelledAt: z.coerce.date().nullable().optional(),
  fulfilledAt: z.coerce.date().nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  subtotalCents: z.number().int().nonnegative(),
  shippingCents: z.number().int().nonnegative(),
  taxCents: z.number().int().nonnegative(),
  discountCents: z.number().int().nonnegative(),
  totalCents: z.number().int().nonnegative(),
  discountCodes: z.array(z.string().max(100)).max(50),
  shippingTitle: z.string().max(200).nullable().optional(),
  shippingAddress: importedAddress.nullable().optional(),
  billingAddress: importedAddress.nullable().optional(),
  paymentMethodName: z.string().max(200).nullable().optional(),
  note: z.string().max(10_000).nullable().optional(),
  createdAt: z.coerce.date(),
  items: z
    .array(
      z.object({
        title: z.string().min(1).max(500),
        variantTitle: z.string().max(500).nullable().optional(),
        sku: z.string().max(200).nullable().optional(),
        vendor: z.string().max(200).nullable().optional(),
        imageUrl: z
          .url({ protocol: /^https?$/ })
          .nullable()
          .optional(),
        unitPriceCents: z.number().int().nonnegative(),
        quantity: z.number().int().min(1).max(9999),
        discountCents: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(500),
})

export const orders = {
  importHistorical: write
    .route({ method: 'POST', path: '/admin/orders/import' })
    .output(z.object({ imported: z.array(orderOutput), skipped: z.array(z.string()) }))
    .input(z.object({ orders: z.array(importedOrder).min(1).max(50) }))
    .handler(({ input, context }) => orderService.importHistoricalMany(context.shop.id, input.orders, db)),

  deleteMany: write
    .route({ method: 'DELETE', path: '/admin/orders/bulk' })
    .output(countOutput)
    .input(z.object({ ids: z.array(z.uuid()).min(1).max(100) }))
    .handler(({ input, context }) => orderService.removeMany(context.shop.id, input.ids, db)),

  list: read
    .route({ method: 'GET', path: '/admin/orders' })
    .output(z.object({ items: z.array(orderListItemOutput), total: z.number().int() }))
    .input(
      pagination.extend({
        customerId: z.uuid().optional(),
        financialStatus: z.enum(FINANCIAL_STATUSES).optional(),
        fulfillmentStatus: z.enum(FULFILLMENT_STATUSES).optional(),
        /** true: cancelled only; false: open only */
        cancelled: z.stringbool().or(z.boolean()).optional(),
        /** Order number (1001 / #1001), email or customer name */
        search: z.string().trim().max(200).optional(),
        tag: z.string().trim().min(1).max(40).optional(),
        riskLevel: z.enum(RISK_LEVELS).optional(),
        cod: z.stringbool().or(z.boolean()).optional(),
      }),
    )
    .handler(({ input, context }) => orderService.list(context.shop.id, input, db)),

  get: read
    .route({ method: 'GET', path: '/admin/orders/{id}' })
    .output(orderDetailOutput)
    .input(id)
    .handler(async ({ input, context }) => {
      const order = await orderService.getById(context.shop.id, input.id, db)
      if (!order) throw new ORPCError('NOT_FOUND')
      return order
    }),

  // Only the custom fields change; the order itself is a record of what was sold
  update: write
    .route({ method: 'PATCH', path: '/admin/orders/{id}' })
    .output(orderDetailOutput)
    .input(id.extend({ customFields: customFieldUpdates }))
    .handler(async ({ input, context }) => {
      await orderService.setCustomFields(context.shop.id, input.id, input.customFields, db)
      return (await orderService.getById(context.shop.id, input.id, db))!
    }),

  // Manual order from the admin (no shipping or payment method; mark it as paid when the money arrives)
  create: write
    .route({ method: 'POST', path: '/admin/orders' })
    .output(orderCreatedOutput)
    .input(
      z
        .object({
          customerId: z.uuid().optional(),
          email: z.email().optional(),
          name: z.string().min(1).optional(),
          phone: z.string().trim().min(1).max(50).optional(),
          note: z.string().trim().min(1).max(5000).optional(),
          // Each line names a variantId, or a productId for single-variant products
          items: z
            .array(
              z.union([
                z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(999) }),
                z.object({ productId: z.uuid(), quantity: z.number().int().min(1).max(999) }),
              ]),
            )
            .min(1),
          // Applied like at checkout; tax needs a shipping address, so manual orders have none
          discountCode: z.string().trim().min(1).max(100).optional(),
        })
        .refine((v) => v.customerId || v.email, { message: 'customerId or email is required' }),
    )
    .handler(({ input, context }) => orderService.create(context.shop.id, input, db)),

  // Shopify "Mark as paid": manual payment received
  markAsPaid: write
    .route({ method: 'POST', path: '/admin/orders/{id}/mark-as-paid' })
    .output(orderOutput)
    .input(id)
    .handler(({ input, context }) => orderService.markAsPaid(context.shop.id, input.id, db)),

  fulfill: write
    .route({ method: 'POST', path: '/admin/orders/{id}/fulfill' })
    .output(orderOutput)
    .input(id.extend(fulfillOrderInput.shape))
    .handler(({ input: { id, ...tracking }, context }) => orderService.fulfill(context.shop.id, id, db, tracking)),

  markDelivered: write
    .route({ method: 'POST', path: '/admin/orders/{id}/mark-delivered' })
    .output(orderOutput)
    .input(id.extend({ fulfillmentId: z.uuid().optional() }))
    .handler(({ input: { id, ...rest }, context }) => orderService.markDelivered(context.shop.id, id, db, rest)),

  // Courier says the parcel came back undelivered (RTO): the shipment is undone and its items go back into stock
  markReturned: write
    .route({ method: 'POST', path: '/admin/orders/{id}/mark-returned' })
    .output(orderOutput)
    .input(
      id.extend({
        fulfillmentId: z.uuid().optional(),
        restock: z.boolean().optional(),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .handler(({ input: { id, ...rest }, context }) => orderService.markReturned(context.shop.id, id, db, rest)),

  // Shopify "Edit order": add items, change quantities, replace shipping; totals are worked out again
  edit: write
    .route({ method: 'POST', path: '/admin/orders/{id}/edit' })
    .output(orderDetailOutput)
    .input(id.extend(editOrderInput.shape))
    .handler(async ({ input: { id, ...rest }, context }) => {
      await orderOps.edit(context.shop.id, id, { ...rest, author: authorOf(context) }, db)
      return (await orderService.getById(context.shop.id, id, db))!
    }),

  setTags: write
    .route({ method: 'PUT', path: '/admin/orders/{id}/tags' })
    .output(orderOutput)
    .input(id.extend({ tags: z.array(z.string().max(40)).max(50) }))
    .handler(({ input, context }) => orderOps.setTags(context.shop.id, input.id, input.tags, db, authorOf(context))),

  addNote: write
    .route({ method: 'POST', path: '/admin/orders/{id}/notes' })
    .output(orderDetailOutput)
    .input(id.extend({ message: z.string().trim().min(1).max(5000) }))
    .handler(({ input, context }) => orderOps.addNote(context.shop.id, input.id, input.message, db, authorOf(context))),

  // Fraud / COD risk (the risk checker sets it; staff can override)
  setRisk: write
    .route({ method: 'PUT', path: '/admin/orders/{id}/risk' })
    .output(orderOutput)
    .input(id.extend(riskInput.shape))
    .handler(({ input: { id, ...rest }, context }) => orderOps.setRisk(context.shop.id, id, rest, db, authorOf(context))),

  requestReturn: write
    .route({ method: 'POST', path: '/admin/orders/{id}/returns' })
    .output(orderReturnOutput)
    .input(
      id.extend({
        lines: returnLinesInput,
        reason: z.string().trim().max(500).optional(),
        note: z.string().trim().max(2000).optional(),
      }),
    )
    .handler(({ input: { id, ...rest }, context }) =>
      orderOps.requestReturn(context.shop.id, id, { ...rest, author: authorOf(context) }, db),
    ),

  approveReturn: write
    .route({ method: 'POST', path: '/admin/orders/{id}/returns/{returnId}/approve' })
    .output(orderReturnOutput)
    .input(id.extend({ returnId: z.uuid() }))
    .handler(({ input, context }) =>
      orderOps.approveReturn(context.shop.id, input.id, input.returnId, db, authorOf(context)),
    ),

  rejectReturn: write
    .route({ method: 'POST', path: '/admin/orders/{id}/returns/{returnId}/reject' })
    .output(orderReturnOutput)
    .input(id.extend({ returnId: z.uuid(), note: z.string().trim().max(2000).optional() }))
    .handler(({ input, context }) =>
      orderOps.rejectReturn(context.shop.id, input.id, input.returnId, db, input.note, authorOf(context)),
    ),

  receiveReturn: write
    .route({ method: 'POST', path: '/admin/orders/{id}/returns/{returnId}/receive' })
    .output(orderReturnOutput)
    .input(id.extend({ returnId: z.uuid(), restock: z.boolean().optional() }))
    .handler(({ input, context }) =>
      orderOps.receiveReturn(
        context.shop.id,
        input.id,
        input.returnId,
        { restock: input.restock, author: authorOf(context) },
        db,
      ),
    ),

  resolveReturn: write
    .route({ method: 'POST', path: '/admin/orders/{id}/returns/{returnId}/resolve' })
    .output(orderReturnOutput)
    .input(z.object({ id: z.uuid(), returnId: z.uuid(), resolution: resolveReturnInput }))
    .handler(({ input, context }) =>
      orderOps.resolveReturn(
        context.shop.id,
        input.id,
        input.returnId,
        { ...input.resolution, author: authorOf(context) },
        db,
      ),
    ),

  bulkFulfill: write
    .route({ method: 'POST', path: '/admin/orders/bulk/fulfill' })
    .output(z.object({ fulfilled: z.array(z.string()), failed: z.array(z.object({ id: z.string(), message: z.string() })) }))
    .input(
      z.object({
        ids: z.array(z.uuid()).min(1).max(100),
        trackingCompany: z.string().trim().max(100).optional(),
      }),
    )
    .handler(({ input: { ids, ...tracking }, context }) => orderOps.fulfillMany(context.shop.id, ids, db, tracking)),

  // Invoice or packing slip PDF for one or many orders (one page per order), base64 in JSON
  documents: read
    .route({ method: 'POST', path: '/admin/orders/documents' })
    .output(documentOutput)
    .input(
      z.object({
        kind: z.enum(['invoice', 'packing_slip']),
        ids: z.array(z.uuid()).min(1).max(100),
        locale: z.enum(['en', 'bn']).optional(),
      }),
    )
    .handler(async ({ input, context }) => {
      const found = await orderOps.getMany(context.shop.id, input.ids, db)
      if (!found.length) throw new ORPCError('NOT_FOUND')
      const branding = await brandingFor(context.shop.id, db, {
        overrides: input.locale ? { locale: input.locale } : undefined,
      })
      const pdf = await renderDocumentsPdf(input.kind, found, branding)
      const name = input.kind === 'invoice' ? 'invoice' : 'packing-slip'
      const suffix = found.length === 1 ? `-${found[0]!.orderNumber}` : `-${found.length}-orders`
      return {
        filename: `${name}${suffix}.pdf`,
        contentType: 'application/pdf' as const,
        base64: Buffer.from(pdf).toString('base64'),
      }
    }),
}

const buyerInput = z.object({
  name: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(50).optional(),
  email: z.email().optional(),
  shippingAddress: draftInput.shape.shippingAddress.unwrap().unwrap().optional(),
})

// Shopify "Draft orders": build an order for a customer, send them the invoice link, or complete it yourself
export const draftOrders = {
  list: read
    .route({ method: 'GET', path: '/admin/draft-orders' })
    .output(z.object({ items: z.array(draftOutput), total: z.number().int() }))
    .input(pagination.extend({ status: z.enum(DRAFT_ORDER_STATUSES).optional() }))
    .handler(({ input, context }) => drafts.listDrafts(context.shop.id, input, db)),

  get: read
    .route({ method: 'GET', path: '/admin/draft-orders/{id}' })
    .output(draftDetailOutput)
    .input(id)
    .handler(({ input, context }) => drafts.getDraft(context.shop.id, input.id, db)),

  create: write
    .route({ method: 'POST', path: '/admin/draft-orders' })
    .output(draftOutput)
    .input(draftInput)
    .handler(({ input, context }) => drafts.createDraft(context.shop.id, input, db)),

  update: write
    .route({ method: 'PATCH', path: '/admin/draft-orders/{id}' })
    .output(draftOutput)
    .input(id.extend(draftInput.partial().shape))
    .handler(({ input: { id, ...rest }, context }) => drafts.updateDraft(context.shop.id, id, rest, db)),

  delete: write
    .route({ method: 'DELETE', path: '/admin/draft-orders/{id}' })
    .output(z.boolean())
    .input(id)
    .handler(({ input, context }) => drafts.deleteDraft(context.shop.id, input.id, db)),

  sendInvoice: write
    .route({ method: 'POST', path: '/admin/draft-orders/{id}/send-invoice' })
    .output(z.object({ draft: draftOutput, token: z.string(), path: z.string() }))
    .input(id)
    .handler(({ input, context }) => drafts.sendInvoice(context.shop.id, input.id, db)),

  complete: write
    .route({ method: 'POST', path: '/admin/draft-orders/{id}/complete' })
    .output(z.object({ draft: draftOutput, order: orderCreatedOutput }))
    .input(id.extend({ markAsPaid: z.boolean().optional() }))
    .handler(({ input, context }) =>
      drafts.completeDraft(context.shop.id, input.id, { markAsPaid: input.markAsPaid }, db),
    ),
}

// Public: the invoice link a draft order sends to the buyer
export const invoices = {
  // What the buyer sees behind the invoice link
  get: pub
    .route({ method: 'GET', path: '/invoice/{token}' })
    .output(draftDetailOutput)
    .input(z.object({ token: z.string().max(100) }))
    .handler(async ({ input }) => {
      const draft = await drafts.findByToken(input.token, db)
      if (!draft) throw new ORPCError('NOT_FOUND')
      return draft
    }),

  // The buyer confirms the order from the invoice link (cash on delivery or manual payment)
  confirm: pub
    .route({ method: 'POST', path: '/invoice/{token}/confirm' })
    .output(z.object({ orderNumber: z.number().int(), totalCents: z.number().int(), currency: z.string() }))
    .input(z.object({ token: z.string().max(100), buyer: buyerInput.optional() }))
    .handler(async ({ input }) => {
      const { order } = await drafts.completeByToken(input.token, input.buyer ?? {}, db)
      return { orderNumber: order.orderNumber, totalCents: order.totalCents, currency: order.currency }
    }),
}

const timezone = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz })
      return true
    } catch {
      return false
    }
  },
  { message: 'Unknown timezone' },
)

export const analytics = {
  // Home dashboard: sales, orders, average order value and returning customers vs the previous period
  overview: scoped('read_orders')
    .route({ method: 'GET', path: '/admin/analytics/overview' })
    .output(analyticsOverviewOutput)
    .input(z.object({ days: z.coerce.number().int().min(1).max(365).default(30), timezone: timezone.default('UTC') }))
    .handler(({ input, context }) => orderAnalytics.overview(context.shop.id, input, db)),
  // Analytics → Reports (reports.ts): whole days [from, to] in the timezone
  ...reportRoutes,
}

// SoftoChain POS (apps/pos): counter sales, returns and the till's lookups. Its own router key (admin.pos) so staff
// permissions file it under the pos area and the plan gate (modules/softochain, plan feature `pos`) can refuse it.
const posSaleInput = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{8,36}$/),
  customerId: z.uuid().optional(),
  phone: z.string().trim().min(1).max(30).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  items: z
    .array(
      z.object({
        variantId: z.uuid(),
        quantity: z.number().int().min(1).max(9999),
        discountCents: z.number().int().min(0).optional(),
      }),
    )
    .min(1)
    .max(200),
  orderDiscountCents: z.number().int().min(0).optional(),
  tax: z.object({ ratePercent: z.number().min(0).max(100), included: z.boolean() }).nullable().optional(),
  roundingStepCents: z.number().int().min(0).max(100_000).optional(),
  tenders: z
    .array(
      z.object({
        method: z.enum(POS_TENDER_METHODS),
        amountCents: z.number().int().min(0),
        reference: z.string().trim().max(100).nullable().optional(),
      }),
    )
    .max(10),
  register: z.string().trim().max(40).optional(),
  cashier: z.string().trim().max(200).nullable().optional(),
  note: z.string().trim().max(2000).optional(),
  offline: z.boolean().optional(),
  soldAt: z.iso.datetime({ offset: true }).optional(),
})

export const pos = {
  createSale: write
    .route({ method: 'POST', path: '/admin/pos/sales' })
    .input(posSaleInput)
    .output(
      z.object({
        replayed: z.boolean(),
        order: orderDetailOutput,
        changeCents: z.number().int(),
        dueCents: z.number().int(),
        stockConflicts: z.array(z.object({ variantId: z.string(), quantity: z.number().int() })),
      }),
    )
    .handler(({ input, context }) =>
      posService.createPosSale(context.shop.id, { ...input, cashier: input.cashier ?? authorOf(context) }, db),
    ),

  refundSale: write
    .route({ method: 'POST', path: '/admin/pos/sales/{id}/refund' })
    .input(
      id.extend({
        lines: z
          .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1), restock: z.boolean().default(true) }))
          .min(1)
          .max(200),
        amountCents: z.number().int().min(0).optional(),
        note: z.string().trim().max(2000).optional(),
        author: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .output(orderOutput)
    .handler(({ input: { id, ...rest }, context }) =>
      posService.refundPosSale(context.shop.id, id, { ...rest, author: rest.author ?? authorOf(context) }, db),
    ),

  searchVariants: read
    .route({ method: 'GET', path: '/admin/pos/variants' })
    .input(z.object({ q: z.string().trim().max(200).default(''), limit: z.coerce.number().int().min(1).max(100).default(30) }))
    .output(
      z.array(
        z.object({
          variantId: z.string(),
          productId: z.string(),
          title: z.string(),
          variantTitle: z.string().nullable(),
          sku: z.string().nullable(),
          barcode: z.string().nullable(),
          priceCents: z.number().int(),
          inventoryQuantity: z.number().int().nullable(),
          inventoryPolicy: z.string(),
        }),
      ),
    )
    .handler(({ input, context }) => posService.searchPosVariants(context.shop.id, input.q, db, input.limit)),

  findCustomers: read
    .route({ method: 'GET', path: '/admin/pos/customers' })
    .input(z.object({ q: z.string().trim().min(2).max(200) }))
    .output(z.array(z.object({ id: z.string(), name: z.string().nullable(), email: z.string(), phone: z.string().nullable() })))
    .handler(({ input, context }) => posService.findPosCustomers(context.shop.id, input.q, db)),

  dailySales: read
    .route({ method: 'GET', path: '/admin/pos/reports/daily' })
    .input(
      z.object({
        from: z.coerce.date(),
        to: z.coerce.date(),
        tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
      }),
    )
    .output(
      z.array(
        z.object({
          day: z.string(),
          orders: z.number().int(),
          grossCents: z.number().int(),
          discountCents: z.number().int(),
          taxCents: z.number().int(),
          totalCents: z.number().int(),
          refundedCents: z.number().int(),
          byMethod: z.record(z.string(), z.number().int()),
        }),
      ),
    )
    .handler(({ input, context }) => {
      if (input.to.getTime() - input.from.getTime() > 400 * 86_400_000) {
        throw new ORPCError('BAD_REQUEST', { message: 'Ask for at most 400 days at a time' })
      }
      return posService.posDailySales(context.shop.id, input, db)
    }),
}
