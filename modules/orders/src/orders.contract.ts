// The shapes of this module's API: what the order and dashboard routes take and answer. Plain Zod, no oRPC or server code (the admin
// imports the inputs for form validation). Cancelling and refunding are routes of @shopnex/payments (they send the refund to the app).
import { createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { customerOutput } from '@shopnex/customers/contract'
import { customFieldValues } from '@shopnex/custom-fields/contract'
import {
  CANCEL_REASONS,
  DRAFT_ORDER_STATUSES,
  draftOrders,
  FINANCIAL_STATUSES,
  FULFILLMENT_STATUSES,
  fulfillments,
  ORDER_EVENT_KINDS,
  orderEvents,
  orderRefunds,
  orderReturns,
  RETURN_STATUSES,
  RISK_LEVELS,
  orderItems,
  orderShippingLines,
  orderTransactions,
  orders,
} from './orders.schema'

export const orderOutput = createSelectSchema(orders, {
  financialStatus: z.enum(FINANCIAL_STATUSES),
  fulfillmentStatus: z.enum(FULFILLMENT_STATUSES),
  cancelReason: z.enum(CANCEL_REASONS).nullable(),
  customFields: customFieldValues,
  riskLevel: z.enum(RISK_LEVELS).nullable(),
  riskReasons: z.array(z.string()),
})

const lineQuantity = z.object({ orderItemId: z.string(), quantity: z.number().int() })
export const orderEventOutput = createSelectSchema(orderEvents, {
  kind: z.enum(ORDER_EVENT_KINDS),
  data: z.record(z.string(), z.unknown()),
})
export const orderRefundOutput = createSelectSchema(orderRefunds, {
  lines: z.array(lineQuantity.extend({ restock: z.boolean() })),
})
export const orderReturnOutput = createSelectSchema(orderReturns, {
  status: z.enum(RETURN_STATUSES),
  lines: z.array(lineQuantity),
})

/** Where the buyer collects the parcel, for a carrier rate that needs a pickup point */
export const pickupPointOutput = z.object({
  /** The carrier's id for the point */
  id: z.string(),
  name: z.string(),
  address1: z.string(),
  address2: z.string().nullable().optional(),
  zip: z.string().nullable(),
  city: z.string(),
  countryCode: z.string(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  distanceMeters: z.number().nullable().optional(),
  openingHours: z.string().nullable().optional(),
})

const shippingLineOutput = createSelectSchema(orderShippingLines, { pickupPoint: pickupPointOutput.nullable() })

export const orderDetailOutput = orderOutput.extend({
  items: z.array(createSelectSchema(orderItems)),
  shippingLines: z.array(shippingLineOutput),
  transactions: z.array(createSelectSchema(orderTransactions)),
  fulfillments: z.array(createSelectSchema(fulfillments, { lines: z.array(lineQuantity) })),
  customer: customerOutput.nullable(),
  events: z.array(orderEventOutput),
  refunds: z.array(orderRefundOutput),
  returns: z.array(orderReturnOutput),
})

// Orders
export const orderListItemOutput = orderOutput.extend({ customerName: z.string().nullable() })
export const orderCreatedOutput = orderOutput.extend({
  items: z.array(createSelectSchema(orderItems)),
  shippingLines: z.array(shippingLineOutput),
})

// Analytics
const totals = z.object({
  salesCents: z.number(),
  orders: z.number().int(),
  averageOrderCents: z.number(),
  returningCustomerRate: z.number(),
})
export const analyticsOverviewOutput = z.object({
  current: totals,
  previous: totals,
  series: z.array(
    z.object({
      date: z.string(),
      previousDate: z.string(),
      salesCents: z.number(),
      orders: z.number().int(),
      previousSalesCents: z.number(),
      previousOrders: z.number().int(),
    }),
  ),
  topProducts: z.array(
    z.object({
      productId: z.string().nullable(),
      title: z.string(),
      imageUrl: z.string().nullable(),
      salesCents: z.number(),
      units: z.number().int(),
    }),
  ),
  attention: z.object({ unfulfilled: z.number().int(), unpaid: z.number().int() }),
})

export const fulfillOrderInput = z.object({
  trackingCompany: z.string().trim().max(100).optional(),
  trackingNumber: z.string().trim().max(100).optional(),
  trackingUrl: z.union([z.url({ protocol: /^https?$/ }).max(500), z.literal('')]).optional(),
  /** Lines and quantities in this shipment; omitted: everything still to ship */
  lines: z
    .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(9999) }))
    .max(500)
    .optional(),
})

// SoftoChain inputs
const addressInput = z.object({
  firstName: z.string().max(100).nullable(),
  lastName: z.string().max(100).nullable(),
  company: z.string().max(200).nullable(),
  address1: z.string().min(1).max(500),
  address2: z.string().max(500).nullable(),
  city: z.string().min(1).max(200),
  province: z.string().max(200).nullable(),
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  zip: z.string().max(20).nullable(),
  phone: z.string().max(50).nullable(),
})

export const refundLinesInput = z
  .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(9999), restock: z.boolean() }))
  .max(500)

export const editOrderInput = z.object({
  add: z
    .array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(999) }))
    .max(100)
    .optional(),
  quantities: z
    .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(0).max(9999) }))
    .max(500)
    .optional(),
  shipping: z
    .object({ title: z.string().trim().min(1).max(200), priceCents: z.number().int().min(0) })
    .nullable()
    .optional(),
  restock: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
})

export const riskInput = z.object({
  riskLevel: z.enum(RISK_LEVELS).nullable(),
  riskReasons: z.array(z.string().trim().max(300)).max(20).optional(),
  cod: z.boolean().optional(),
})

export const returnLinesInput = z
  .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(9999) }))
  .min(1)
  .max(500)

export const resolveReturnInput = z.discriminatedUnion('resolution', [
  z.object({
    resolution: z.literal('refund'),
    amountCents: z.number().int().min(0).optional(),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({
    resolution: z.literal('exchange'),
    items: z
      .array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(999) }))
      .min(1)
      .max(100),
    note: z.string().trim().max(1000).optional(),
  }),
])

export const draftInput = z.object({
  lines: z
    .array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(999) }))
    .max(200),
  customerId: z.uuid().nullable().optional(),
  email: z.email().nullable().optional(),
  name: z.string().trim().max(200).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  shippingAddress: addressInput.nullable().optional(),
  shipping: z
    .object({ title: z.string().trim().min(1).max(200), priceCents: z.number().int().min(0) })
    .nullable()
    .optional(),
  discountCode: z.string().trim().max(100).nullable().optional(),
  note: z.string().trim().max(5000).nullable().optional(),
  tags: z.array(z.string().max(40)).max(50).optional(),
  cod: z.boolean().optional(),
})

export const draftOutput = createSelectSchema(draftOrders, {
  status: z.enum(DRAFT_ORDER_STATUSES),
  lines: z.array(z.object({ variantId: z.string(), quantity: z.number().int() })),
  shipping: z.object({ title: z.string(), priceCents: z.number().int() }).nullable(),
})

export const draftDetailOutput = draftOutput.extend({
  shopName: z.string(),
  currency: z.string(),
  items: z.array(
    z.object({
      variantId: z.string(),
      title: z.string(),
      variantTitle: z.string().nullable(),
      sku: z.string().nullable(),
      imageUrl: z.string().nullable(),
      unitPriceCents: z.number().int(),
      quantity: z.number().int(),
      available: z.number().int().nullable(),
    }),
  ),
  subtotalCents: z.number().int(),
  shippingCents: z.number().int(),
  estimatedTotalCents: z.number().int(),
})

/** A PDF, base64-encoded (oRPC answers JSON) */
export const documentOutput = z.object({ filename: z.string(), contentType: z.literal('application/pdf'), base64: z.string() })
