// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Payment methods (what a shop offers at checkout: manual ones and the one each payments app registers) and the
// payment and refund sessions for payments apps (Shopify Payments Apps API). ShopNex creates a session for an
// amount it decides, sends it to the app, and the app resolves or rejects it through the Admin API. Only
// ShopNex changes the order: an app can say "paid" for a session, never for an arbitrary order or amount.
import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { apps, shops } from '@shopnex/core/schema'
import { orders, orderTransactions } from '@shopnex/orders/schema'

// 'manual': paid outside ShopNex (bank transfer, cash on delivery…) and marked as paid by staff.
// 'app': a payments app (Stripe…) takes the payment; it registers the method itself (Shopify paymentsAppConfigure)
// and resolves payment sessions through the Admin API.
export const PAYMENT_PROVIDERS = ['manual', 'app'] as const
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number]

// SoftoChain: what a manual method asks of the buyer. 'standard': nothing (bank transfer, cash on delivery…).
// 'bkash_personal': the buyer sends money to the shop's own bKash personal number and enters their sender number and
// the bKash transaction id (TrxID) at checkout; staff check it in the bKash app and verify or reject it. Never paid
// automatically.
export const PAYMENT_METHOD_KINDS = ['standard', 'bkash_personal'] as const
export type PaymentMethodKind = (typeof PAYMENT_METHOD_KINDS)[number]

export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<PaymentProvider>().notNull().default('manual'),
    // Shown at checkout, e.g. "Bank transfer"
    name: text('name').notNull(),
    // Shopify "additional details": shown when the buyer picks this method at checkout
    additionalDetails: text('additional_details'),
    // Shopify "payment instructions": shown after the order is placed (and copied onto the order)
    instructions: text('instructions'),
    active: boolean('active').notNull().default(true),
    position: integer('position').notNull().default(0),
    // SoftoChain: manual methods only (see PAYMENT_METHOD_KINDS); walletNumber is the shop's own number for
    // 'bkash_personal', shown to the buyer at checkout
    kind: text('kind').$type<PaymentMethodKind>().notNull().default('standard'),
    walletNumber: text('wallet_number'),
    // Payments apps only: the app, its gateway name (snapshotted on orders as paymentGateway, e.g. "stripe")
    // and where payment / refund sessions are sent
    appId: uuid('app_id').references(() => apps.id, { onDelete: 'cascade' }),
    gateway: text('gateway'),
    // Set by the app (e.g. false until the merchant enters provider keys); checkout needs active and ready
    ready: boolean('ready').notNull().default(true),
    paymentSessionUrl: text('payment_session_url'),
    refundSessionUrl: text('refund_session_url'),
    // SoftoChain (WS-2): optional. Pending payment sessions are POSTed here (signed, kind 'reconcile') so the app asks
    // its gateway what happened to a payment whose callback never arrived
    reconcileSessionUrl: text('reconcile_session_url'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('payment_methods_shop_idx').on(t.shopId, t.position),
    // One method per payments app and shop
    uniqueIndex('payment_methods_shop_app_idx').on(t.shopId, t.appId),
  ],
)

export const PAYMENT_SESSION_KINDS = ['payment', 'refund'] as const
export type PaymentSessionKind = (typeof PAYMENT_SESSION_KINDS)[number]

// pending → resolved | rejected | expired (ShopNex gives up waiting after expiresAt)
export const PAYMENT_SESSION_STATUSES = ['pending', 'resolved', 'rejected', 'expired'] as const
export type PaymentSessionStatus = (typeof PAYMENT_SESSION_STATUSES)[number]

// timestamptz: the expiry sweep compares these with JS dates
export const paymentSessions = pgTable(
  'payment_sessions',
  {
    // Sent to the app as the session id; it passes it back to resolve / reject
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    appId: uuid('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    // The method the buyer chose (retrying a payment sends it to the same app)
    paymentMethodId: uuid('payment_method_id').references(() => paymentMethods.id, { onDelete: 'set null' }),
    kind: text('kind').$type<PaymentSessionKind>().notNull(),
    status: text('status').$type<PaymentSessionStatus>().notNull().default('pending'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    // Payment: where the app sends the buyer to pay (from the app's response)
    redirectUrl: text('redirect_url'),
    // The provider's reference, given on resolve (payment intent, refund id…)
    externalId: text('external_id'),
    // Why it was rejected / expired, shown to staff
    errorMessage: text('error_message'),
    // Refund: the pending refund transaction it settles. Payment: the sale recorded when it resolved.
    transactionId: uuid('transaction_id').references(() => orderTransactions.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    // SoftoChain (WS-2): when the reconciliation worker last asked the app about this pending session
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payment_sessions_order_idx').on(t.orderId, t.createdAt),
    index('payment_sessions_pending_idx').on(t.status, t.expiresAt),
  ],
)

export type PaymentSession = typeof paymentSessions.$inferSelect

// --- SoftoChain (WS-2): cash on delivery policy and risk flags ---

// How much a cash-on-delivery order must pay online up front: nothing, the delivery charge, a percentage of the
// total, or a fixed amount. The rest is collected in cash on delivery.
export const COD_ADVANCE_MODES = ['none', 'delivery_charge', 'percent', 'fixed'] as const
export type CodAdvanceMode = (typeof COD_ADVANCE_MODES)[number]

export const codPolicies = pgTable('cod_policies', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  // Payment methods that count as cash on delivery (manual ones). Empty: a manual method named like "Cash on delivery"
  codMethodIds: uuid('cod_method_ids').array().notNull().default([]),
  // The payments-app method the advance is paid through (bKash…). Null: the first ready app method
  advanceMethodId: uuid('advance_method_id').references(() => paymentMethods.id, { onDelete: 'set null' }),
  advanceMode: text('advance_mode').$type<CodAdvanceMode>().notNull().default('none'),
  // advanceMode 'percent': 1-100
  advancePercent: integer('advance_percent').notNull().default(0),
  // advanceMode 'fixed', in cents
  advanceFixedCents: integer('advance_fixed_cents').notNull().default(0),
  // Orders above this total can't be paid in cash at all (null: no limit)
  maxCodCents: integer('max_cod_cents'),
  // A buyer's first order (no earlier order with this phone or customer) must pay the advance even when the mode is
  // 'none' (then the delivery charge)
  requireAdvanceFirstOrder: boolean('require_advance_first_order').notNull().default(false),
  // Orders above this total must pay the advance (null: off)
  requireAdvanceAboveCents: integer('require_advance_above_cents'),
  // Normalised phone numbers (8801XXXXXXXXX) that can't order with cash on delivery
  blockedPhones: text('blocked_phones').array().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
export type CodPolicy = typeof codPolicies.$inferSelect

// The COD decision taken when an order was placed: which flags it raised and how it was split. One row per order,
// kept here so the orders table (owned by the orders module) stays unchanged.
export const orderRiskAssessments = pgTable(
  'order_risk_assessments',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // e.g. first_order, high_value, max_cod_exceeded, blocked_phone, invalid_phone
    flags: text('flags').array().notNull().default([]),
    // 'cod' (all cash), 'advance' (advanceCents online first, the rest cash), 'blocked'
    decision: text('decision').notNull(),
    advanceCents: integer('advance_cents').notNull().default(0),
    codCents: integer('cod_cents').notNull().default(0),
    // decision 'advance': the payments-app method the advance is paid through
    advanceMethodId: uuid('advance_method_id'),
    phone: text('phone'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orderId] }), index('order_risk_shop_idx').on(t.shopId, t.createdAt)],
)
export type OrderRiskAssessment = typeof orderRiskAssessments.$inferSelect

export type PaymentMethod = typeof paymentMethods.$inferSelect

// SoftoChain: what the buyer entered for a 'bkash_personal' order. pending → verified (staff saw the money; the order is
// marked as paid) | rejected (the order stays unpaid). One per order; a TrxID is used once per shop, whatever its status.
export const WALLET_PAYMENT_STATUSES = ['pending', 'verified', 'rejected'] as const
export type WalletPaymentStatus = (typeof WALLET_PAYMENT_STATUSES)[number]

export const walletPayments = pgTable(
  'wallet_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    paymentMethodId: uuid('payment_method_id').references(() => paymentMethods.id, { onDelete: 'set null' }),
    // 'bkash_personal'
    kind: text('kind').$type<PaymentMethodKind>().notNull(),
    // The shop's number the buyer was shown, and the buyer's own number (both 01XXXXXXXXX)
    walletNumber: text('wallet_number').notNull(),
    senderNumber: text('sender_number').notNull(),
    // Upper case
    trxId: text('trx_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: text('status').$type<WalletPaymentStatus>().notNull().default('pending'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_payments_order_idx').on(t.orderId),
    uniqueIndex('wallet_payments_shop_trx_idx').on(t.shopId, t.trxId),
    index('wallet_payments_shop_status_idx').on(t.shopId, t.status),
  ],
)
export type WalletPayment = typeof walletPayments.$inferSelect
