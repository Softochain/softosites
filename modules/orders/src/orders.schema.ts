// Modeled on Shopify's Order: separate financial and fulfillment status, cancellation as its own
// fact (cancelledAt), money totals split into subtotal/shipping/tax/discounts, address snapshots,
// shipping lines, payment transactions and fulfillments.
import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { customers } from '@shopnex/customers/schema'
import { shops } from '@shopnex/core/schema'
import { discounts } from '@shopnex/pricing/schema'
import { products, productVariants } from '@shopnex/catalog/schema'
import { channels } from '@shopnex/channels/schema'
import { type CustomFieldValues } from '@shopnex/custom-fields/schema'

// Shopify displayFinancialStatus (lowercase). Manual payments stay `pending` until marked as paid.
export const FINANCIAL_STATUSES = [
  'pending',
  'authorized',
  'partially_paid',
  'paid',
  'partially_refunded',
  'refunded',
  'voided',
] as const
export type FinancialStatus = (typeof FINANCIAL_STATUSES)[number]

// Shopify displayFulfillmentStatus (subset: no holds/scheduling yet)
export const FULFILLMENT_STATUSES = ['unfulfilled', 'partially_fulfilled', 'fulfilled'] as const
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number]

// Shopify OrderCancelReason
export const CANCEL_REASONS = ['customer', 'declined', 'fraud', 'inventory', 'staff', 'other'] as const
export type CancelReason = (typeof CANCEL_REASONS)[number]

// Shopify MailingAddress. Stored as a snapshot on the order: later edits elsewhere never rewrite it.
export type MailingAddress = {
  firstName: string | null
  lastName: string | null
  company: string | null
  address1: string
  address2: string | null
  city: string
  /** State / province / region, free text */
  province: string | null
  /** ISO 3166-1 alpha-2, e.g. "US" */
  countryCode: string
  zip: string | null
  phone: string | null
  /** SoftoChain: the Bangladesh address picked from the bundled dataset (province = division, city = district) */
  bd?: { divisionId: string; districtId: string; thanaId: string | null; area: string | null }
}

// Shopify TaxLine, order level (one per rate charged)
export type TaxLine = { title: string; ratePercent: number; amountCents: number }

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // Per-shop sequence starting at 1001 (shops.next_order_number); shown as "#1001"
    orderNumber: integer('order_number').notNull(),
    // Where the order was placed (Shopify: channel); kept when the order is, so a channel with orders can’t be deleted
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    // Snapshot of the contact details at order time (customer record may change)
    email: text('email').notNull(),
    phone: text('phone'),
    financialStatus: text('financial_status').$type<FinancialStatus>().notNull().default('pending'),
    fulfillmentStatus: text('fulfillment_status').$type<FulfillmentStatus>().notNull().default('unfulfilled'),
    cancelledAt: timestamp('cancelled_at'),
    cancelReason: text('cancel_reason').$type<CancelReason>(),
    currency: text('currency').notNull().default('USD'),
    // totalCents = subtotal + shipping - discounts + tax (tax only when not already included in prices).
    // discountCents covers line discounts and shipping discounts; shippingCents is before discounts.
    subtotalCents: integer('subtotal_cents').notNull(),
    shippingCents: integer('shipping_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull().default(0),
    discountCents: integer('discount_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    // Snapshot of the shop setting: true when taxCents is part of the prices rather than added on top
    taxesIncluded: boolean('taxes_included').notNull().default(false),
    taxLines: jsonb('tax_lines').$type<TaxLine[]>().notNull().default([]),
    discountCodes: text('discount_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    shippingAddress: jsonb('shipping_address').$type<MailingAddress>(),
    billingAddress: jsonb('billing_address').$type<MailingAddress>(),
    // Payment method chosen at checkout, snapshotted (Shopify paymentGatewayNames + manual method details)
    paymentGateway: text('payment_gateway'),
    // The language of the storefront when the order was placed (the shop's language for now; the customer's own once
    // shops can have several). Null on orders from before this existed and on imported ones: it can't be rebuilt later.
    languageCode: text('language_code'),
    paymentMethodName: text('payment_method_name'),
    paymentInstructions: text('payment_instructions'),
    note: text('note'),
    // Values of the shop's custom fields (custom_field_definitions), by key
    customFields: jsonb('custom_fields').$type<CustomFieldValues>().notNull().default({}),
    // SoftoChain: staff labels (Shopify order tags), filterable in the list
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // SoftoChain: fraud / delivery risk, set by risk checks (WS-2) or staff; null = not assessed
    riskLevel: text('risk_level').$type<RiskLevel>(),
    riskReasons: jsonb('risk_reasons').$type<string[]>().notNull().default([]),
    // SoftoChain: cash on delivery (the courier collects the money)
    cod: boolean('cod').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('orders_shop_created_idx').on(t.shopId, t.createdAt),
    uniqueIndex('orders_shop_number_idx').on(t.shopId, t.orderNumber),
    index('orders_tags_idx').using('gin', t.tags),
  ],
)

export const RISK_LEVELS = ['low', 'medium', 'high'] as const
export type RiskLevel = (typeof RISK_LEVELS)[number]

// Title/price are copied at order time so later catalog edits don't rewrite history
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    // Snapshots at order time
    variantTitle: text('variant_title'),
    sku: text('sku'),
    vendor: text('vendor'),
    imageUrl: text('image_url'),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
    // Shopify LineItem.totalDiscount: this line's share of order discounts (for the whole quantity)
    discountCents: integer('discount_cents').notNull().default(0),
    // SoftoChain: how many of `quantity` are shipped now (a courier return takes them off again)
    fulfilledQuantity: integer('fulfilled_quantity').notNull().default(0),
    // Refunded before they shipped: they will never ship (fulfillable = quantity - fulfilled - cancelled)
    cancelledQuantity: integer('cancelled_quantity').notNull().default(0),
    // Every unit refunded, shipped or not (at most `quantity`)
    refundedQuantity: integer('refunded_quantity').notNull().default(0),
  },
  (t) => [index('order_items_order_idx').on(t.orderId)],
)

/** A pickup point chosen at checkout, as the carrier app described it (see @shopnex/marketplace-sdk/shipping) */
export type PickupPoint = {
  id: string
  name: string
  address1: string
  address2?: string | null
  zip: string | null
  city: string
  countryCode: string
  latitude?: number | null
  longitude?: number | null
  distanceMeters?: number | null
  openingHours?: string | null
}

// Shopify ShippingLine: the delivery method chosen at checkout, snapshotted
export const orderShippingLines = pgTable(
  'order_shipping_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // The shipping rate it came from (null once that rate is deleted)
    code: text('code'),
    priceCents: integer('price_cents').notNull(),
    // Free-shipping discount taken off this line
    discountCents: integer('discount_cents').notNull().default(0),
    // Where the buyer collects the parcel, for a carrier rate that needs a pickup point (null: delivered to the address)
    pickupPoint: jsonb('pickup_point').$type<PickupPoint>(),
  },
  (t) => [index('order_shipping_lines_order_idx').on(t.orderId)],
)

// The gateway of transactions that are gift card money: spent at checkout (a sale), given back to the card (a refund).
// Internal, like 'manual': nothing is sent to a payments app for it.
export const GIFT_CARD_GATEWAY = 'gift_card'

// Shopify OrderTransaction
export const TRANSACTION_KINDS = ['sale', 'authorization', 'capture', 'refund', 'void'] as const
export type TransactionKind = (typeof TRANSACTION_KINDS)[number]
export const TRANSACTION_STATUSES = ['pending', 'success', 'failure', 'error'] as const
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number]

export const orderTransactions = pgTable(
  'order_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<TransactionKind>().notNull(),
    status: text('status').$type<TransactionStatus>().notNull(),
    // 'manual' for manual payment methods; provider name (e.g. 'stripe') otherwise
    gateway: text('gateway').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    // Provider's reference (payment intent, charge id…)
    externalId: text('external_id'),
    errorMessage: text('error_message'),
    processedAt: timestamp('processed_at').notNull().defaultNow(),
  },
  (t) => [index('order_transactions_order_idx').on(t.orderId)],
)

// Shopify Fulfillment: one shipment, with the quantity of each line it carries
export const FULFILLMENT_RECORD_STATUSES = ['success', 'cancelled'] as const
export type FulfillmentRecordStatus = (typeof FULFILLMENT_RECORD_STATUSES)[number]

export const fulfillments = pgTable(
  'fulfillments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').$type<FulfillmentRecordStatus>().notNull().default('success'),
    trackingCompany: text('tracking_company'),
    trackingNumber: text('tracking_number'),
    trackingUrl: text('tracking_url'),
    // SoftoChain: when the parcel reached the customer (staff mark it, or a carrier app reports it)
    deliveredAt: timestamp('delivered_at'),
    // SoftoChain: the courier brought the parcel back undelivered (its lines count as unshipped again)
    returnedAt: timestamp('returned_at'),
    // The lines and quantities this shipment carries (empty on shipments from before partial fulfilment: everything)
    lines: jsonb('lines').$type<OrderLineQuantity[]>().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('fulfillments_order_idx').on(t.orderId)],
)

export type OrderLineQuantity = { orderItemId: string; quantity: number }

// SoftoChain: the order's timeline (Shopify order events): staff notes and every change, newest last
export const ORDER_EVENT_KINDS = [
  'note',
  'edited',
  'paid',
  'fulfilled',
  'delivered',
  'returned',
  'cancelled',
  'refunded',
  'return',
  'tags',
  'risk',
] as const
export type OrderEventKind = (typeof ORDER_EVENT_KINDS)[number]

export const orderEvents = pgTable(
  'order_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<OrderEventKind>().notNull(),
    message: text('message').notNull(),
    // Details of the change (edit diff, amounts, lines)
    data: jsonb('data').$type<OrderEventData>().notNull().default({}),
    // Who did it: a staff email/name, an app, or null for the system
    author: text('author'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('order_events_order_idx').on(t.orderId, t.createdAt)],
)

export type RefundLine = { orderItemId: string; quantity: number; restock: boolean }

// SoftoChain: Shopify Refund: money and/or items given back, with whether the items went back on the shelf
export const orderRefunds = pgTable(
  'order_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    lines: jsonb('lines').$type<RefundLine[]>().notNull().default([]),
    note: text('note'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('order_refunds_order_idx').on(t.orderId)],
)

// requested → approved → received → refunded | exchanged; requested → rejected; approved → cancelled
export const RETURN_STATUSES = ['requested', 'approved', 'rejected', 'received', 'refunded', 'exchanged', 'cancelled'] as const
export type ReturnStatus = (typeof RETURN_STATUSES)[number]

export const orderReturns = pgTable(
  'order_returns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').$type<ReturnStatus>().notNull().default('requested'),
    lines: jsonb('lines').$type<OrderLineQuantity[]>().notNull(),
    reason: text('reason'),
    note: text('note'),
    // Whether received items went back into stock
    restocked: boolean('restocked').notNull().default(false),
    refundId: uuid('refund_id').references(() => orderRefunds.id, { onDelete: 'set null' }),
    exchangeOrderId: uuid('exchange_order_id').references(() => orders.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('order_returns_order_idx').on(t.orderId)],
)

export const DRAFT_ORDER_STATUSES = ['open', 'invoice_sent', 'completed'] as const
export type DraftOrderStatus = (typeof DRAFT_ORDER_STATUSES)[number]
export type DraftLine = { variantId: string; quantity: number }
export type DraftShipping = { title: string; priceCents: number }

// SoftoChain: Shopify DraftOrder: an order staff put together (phone, chat, Facebook), sent to the buyer as an invoice link
export const draftOrders = pgTable(
  'draft_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    status: text('status').$type<DraftOrderStatus>().notNull().default('open'),
    lines: jsonb('lines').$type<DraftLine[]>().notNull().default([]),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    email: text('email'),
    name: text('name'),
    phone: text('phone'),
    shippingAddress: jsonb('shipping_address').$type<MailingAddress>(),
    shipping: jsonb('shipping').$type<DraftShipping>(),
    discountCode: text('discount_code'),
    note: text('note'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    cod: boolean('cod').notNull().default(true),
    // Secret part of the public invoice link (/invoice/{token}); set when the invoice is first sent
    invoiceToken: text('invoice_token'),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('draft_orders_shop_idx').on(t.shopId, t.createdAt),
    uniqueIndex('draft_orders_token_idx').on(t.invoiceToken),
  ],
)

export type Order = typeof orders.$inferSelect
export type OrderItem = typeof orderItems.$inferSelect
export type OrderShippingLine = typeof orderShippingLines.$inferSelect
export type OrderTransaction = typeof orderTransactions.$inferSelect
export type Fulfillment = typeof fulfillments.$inferSelect
export type OrderEventRow = typeof orderEvents.$inferSelect
export type OrderRefund = typeof orderRefunds.$inferSelect
export type OrderReturn = typeof orderReturns.$inferSelect
export type DraftOrder = typeof draftOrders.$inferSelect

// One row per order that used a discount (usage counts, "once per customer"). It is orders' table: it points at the order and
// the customer, and at the discount, which @shopnex/pricing owns (orders depends on pricing, never the other way round).
export const discountRedemptions = pgTable(
  'discount_redemptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discountId: uuid('discount_id')
      .notNull()
      .references(() => discounts.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('discount_redemptions_discount_customer_idx').on(t.discountId, t.customerId)],
)

/** What a timeline entry records beside its message: plain JSON, so it travels through server functions as is */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
export type OrderEventData = { [key: string]: JsonValue }
