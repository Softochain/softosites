// The shapes of this module's API: what the Settings → Payments routes and the payments-app routes take and answer. Plain
// Zod, no oRPC or server code.
import { createInsertSchema, createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { CANCEL_REASONS } from '@shopnex/orders/schema'
import {
  COD_ADVANCE_MODES,
  PAYMENT_METHOD_KINDS,
  WALLET_PAYMENT_STATUSES,
  codPolicies,
  orderRiskAssessments,
  paymentMethods,
  walletPayments,
} from './payments.schema'
import { apps } from '@shopnex/core/schema'

export const paymentMethodInput = createInsertSchema(paymentMethods, {
  name: (s) => s.trim().min(1).max(100),
  additionalDetails: (s) => s.max(2000),
  instructions: (s) => s.max(5000),
})
  .pick({ name: true, additionalDetails: true, instructions: true, active: true })
  // SoftoChain: 'bkash_personal' needs the shop's own bKash personal number (01XXXXXXXXX); both are optional so older
  // callers keep creating standard methods
  .extend({
    kind: z.enum(PAYMENT_METHOD_KINDS).optional(),
    walletNumber: z.string().trim().max(20).nullish(),
  })

// SoftoChain: bKash Personal (Send Money) proofs, reviewed on the order page
export const walletPaymentOutput = createSelectSchema(walletPayments, {
  kind: z.enum(PAYMENT_METHOD_KINDS),
  status: z.enum(WALLET_PAYMENT_STATUSES),
})
export const walletRejectInput = z.object({ reason: z.string().trim().max(500).optional() })

// Payments apps (Shopify paymentsAppConfigure)
export const paymentsAppConfigureInput = z.object({
  /** Shown at checkout when the method is first created, e.g. "Credit card" (staff can rename it) */
  name: z.string().trim().min(1).max(100),
  /** Gateway name snapshotted on orders, e.g. "stripe" */
  gateway: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'Lowercase letters, digits, - and _')
    .refine((g) => g !== 'manual' && g !== 'app', 'Reserved gateway name'),
  /** Receives signed PaymentSessionRequests; must be on the app's own origin */
  paymentSessionUrl: z.url({ protocol: /^https?$/ }),
  /** Receives signed RefundSessionRequests; must be on the app's own origin */
  refundSessionUrl: z.url({ protocol: /^https?$/ }),
  /** SoftoChain (WS-2), optional: receives signed ReconcileSessionRequests for payments whose callback never came */
  reconcileSessionUrl: z.url({ protocol: /^https?$/ }).optional(),
  /** false hides the method at checkout (e.g. until the merchant has entered provider keys) */
  ready: z.boolean(),
})

export const paymentMethodOutput = createSelectSchema(paymentMethods, {
  provider: z.enum(['manual', 'app']),
  kind: z.enum(PAYMENT_METHOD_KINDS),
})

/** Apps a shop can install for a job (payments, shipping) */
export const availableAppsOutput = z.object({
  instanceUrl: z.string(),
  apps: z.array(
    createSelectSchema(apps).pick({
      id: true,
      name: true,
      description: true,
      iconUrl: true,
      appUrl: true,
      clientId: true,
      redirectUrls: true,
    }),
  ),
})

// Payments
export const paymentSessionOutput = z.object({
  id: z.uuid(),
  kind: z.enum(['refund', 'payment']),
  status: z.enum(['pending', 'resolved', 'rejected', 'expired']),
  orderId: z.uuid(),
  amount: z.object({ cents: z.number().int(), currency: z.string() }),
  externalId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  expiresAt: z.date(),
  resolvedAt: z.date().nullable(),
})
export const paymentsAppOutput = createSelectSchema(paymentMethods).pick({
  id: true,
  name: true,
  gateway: true,
  ready: true,
  active: true,
})

// Cancelling and refunding an order: its routes are here because they send the refund to the payments app
export const cancelOrderInput = z.object({
  reason: z.enum(CANCEL_REASONS),
  restock: z.boolean(),
})

export const refundOrderInput = z
  .object({
    // In the smallest unit of the order's currency (cents), at most what is left to refund. Omitted with `lines`: the
    // value of those items. Zero with `lines`: the items leave the order (and are restocked) without money back
    amountCents: z.number().int().min(0).optional(),
    // SoftoChain: item-level refund; `restock` puts the units back into stock
    lines: z
      .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(9999), restock: z.boolean() }))
      .max(500)
      .optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((v) => (v.amountCents ?? 0) > 0 || (v.lines?.length ?? 0) > 0, {
    message: 'Give an amount above zero or the items to refund',
  })

// SoftoChain (WS-2): cash on delivery policy (amounts in cents of the shop's currency)
const cents = z.number().int().nonnegative()
export const codPolicyInput = z.object({
  codMethodIds: z.array(z.uuid()).max(20).optional(),
  advanceMethodId: z.uuid().nullable().optional(),
  advanceMode: z.enum(COD_ADVANCE_MODES).optional(),
  advancePercent: z.number().int().min(0).max(100).optional(),
  advanceFixedCents: cents.optional(),
  maxCodCents: cents.nullable().optional(),
  requireAdvanceFirstOrder: z.boolean().optional(),
  requireAdvanceAboveCents: cents.nullable().optional(),
  blockedPhones: z.array(z.string().max(30)).max(5000).optional(),
})
export const codPolicyOutput = createSelectSchema(codPolicies, { advanceMode: z.enum(COD_ADVANCE_MODES) }).extend({
  saved: z.boolean(),
})
export const orderRiskOutput = createSelectSchema(orderRiskAssessments)
