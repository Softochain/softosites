import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { orderOutput } from '@shopnex/orders/contract'
import { marketplaceService } from '@shopnex/apps'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import {
  availableAppsOutput,
  cancelOrderInput,
  refundOrderInput,
  paymentMethodInput,
  paymentMethodOutput,
  paymentSessionOutput,
  paymentsAppConfigureInput,
  paymentsAppOutput,
  walletPaymentOutput,
  walletRejectInput,
} from './payments.contract'
import * as paymentMethodService from './payment-methods'
import * as paymentsAppService from './methods'
import type { PaymentSession } from './payments.schema'
import * as paymentService from './sessions'
import * as codService from './cod'
import * as walletService from './wallet'
import { codPolicyInput, codPolicyOutput, orderRiskOutput } from './payments.contract'

const { paymentsApp, scoped, shopManager } = createProcedures()

const id = z.object({ id: z.uuid() })
const found = <T>(row: T | null) => {
  if (!row) throw new ORPCError('NOT_FOUND')
  return row
}

// What an app sees of a session (amounts are ShopNex's: the app reports outcomes, never amounts)
const view = (s: PaymentSession) => ({
  id: s.id,
  kind: s.kind,
  status: s.status,
  orderId: s.orderId,
  amount: { cents: s.amountCents, currency: s.currency },
  externalId: s.externalId,
  errorMessage: s.errorMessage,
  expiresAt: s.expiresAt,
  resolvedAt: s.resolvedAt,
})

// Payments apps (see @shopnex/marketplace-sdk/payments): register the shop's payment method, then resolve or
// reject the payment / refund sessions ShopNex sends them. App tokens only.
export const paymentsAppApi = {
  configure: paymentsApp
    .route({ method: 'POST', path: '/admin/payments-app/configure' })
    .output(paymentsAppOutput)
    .input(paymentsAppConfigureInput)
    .handler(async ({ input, context }) => {
      const method = await paymentsAppService.configure(context.shop.id, context.appId, input, db)
      return { id: method.id, name: method.name, gateway: method.gateway, ready: method.ready, active: method.active }
    }),
}

export const paymentSessions = {
  get: paymentsApp
    .route({ method: 'GET', path: '/admin/payment-sessions/{id}' })
    .output(paymentSessionOutput)
    .input(id)
    .handler(async ({ input, context }) =>
      view(await paymentService.get(context.shop.id, context.appId, input.id, db)),
    ),

  // The provider took the payment (or made the refund). Idempotent.
  resolve: paymentsApp
    .route({ method: 'POST', path: '/admin/payment-sessions/{id}/resolve' })
    .output(paymentSessionOutput)
    .input(
      id.extend({
        externalId: z.string().trim().min(1).max(255).optional(),
        // SoftoChain (WS-2): what the provider says it took; a mismatch is refused (409) and changes nothing
        amount: z.object({ cents: z.number().int().nonnegative(), currency: z.string().min(3).max(3) }).optional(),
      }),
    )
    .handler(async ({ input, context }) =>
      view(
        await paymentService.resolve(
          context.shop.id,
          context.appId,
          input.id,
          { externalId: input.externalId, amount: input.amount },
          db,
        ),
      ),
    ),

  // One attempt failed (card declined…) but the buyer can retry on the same page: the session stays open.
  attemptFailed: paymentsApp
    .route({ method: 'POST', path: '/admin/payment-sessions/{id}/attempt-failed' })
    .output(paymentSessionOutput)
    .input(id.extend({ reason: z.string().trim().min(1).max(500) }))
    .handler(async ({ input, context }) =>
      view(await paymentService.attemptFailed(context.shop.id, context.appId, input.id, { reason: input.reason }, db)),
    ),

  // Declined or failed at the provider. Idempotent; the buyer can try again.
  reject: paymentsApp
    .route({ method: 'POST', path: '/admin/payment-sessions/{id}/reject' })
    .output(paymentSessionOutput)
    .input(id.extend({ reason: z.string().trim().min(1).max(500) }))
    .handler(async ({ input, context }) =>
      view(await paymentService.reject(context.shop.id, context.appId, input.id, { reason: input.reason }, db)),
    ),
}

// Settings → Payments: payments apps this shop could install (Install opens the app, which starts OAuth)
export const paymentApps = {
  available: shopManager
    .route({ method: 'GET', path: '/admin/payment-apps/available' })
    .output(availableAppsOutput)
    .handler(async ({ context }) => {
      const [instanceUrl, apps] = await Promise.all([
        marketplaceService.instanceUrl(),
        paymentsAppService.availableApps(context.shop.id, db),
      ])
      return { instanceUrl, apps }
    }),
}

// Settings → Payments: manual payment methods (bank transfer, cash on delivery…)
export const paymentMethods = {
  list: shopManager
    .route({ method: 'GET', path: '/admin/payment-methods' })
    .output(z.array(paymentMethodOutput))
    .handler(({ context }) => paymentMethodService.list(context.shop.id, {}, db)),
  create: shopManager
    .route({ method: 'POST', path: '/admin/payment-methods' })
    .output(paymentMethodOutput)
    .input(paymentMethodInput)
    .handler(({ input, context }) => paymentMethodService.create(context.shop.id, input, db)),
  update: shopManager
    .route({ method: 'PATCH', path: '/admin/payment-methods/{id}' })
    .output(paymentMethodOutput)
    .input(id.extend(paymentMethodInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await paymentMethodService.update(context.shop.id, id, patch, db)),
    ),
  delete: shopManager
    .route({ method: 'DELETE', path: '/admin/payment-methods/{id}' })
    .output(paymentMethodOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await paymentMethodService.remove(context.shop.id, input.id, db))),
}

// The order routes that send money back through a payments app: orders cannot call payments, so payments has these two. The api package
// puts them with the rest of /admin/orders.
const write = scoped('write_orders')
export const orders = {
  cancel: write
    .route({ method: 'POST', path: '/admin/orders/{id}/cancel' })
    .output(orderOutput)
    .input(id.extend(cancelOrderInput.shape))
    // Paid through a payments app: the refund is sent to it and the order shows refunded once it confirms
    .handler(({ input: { id, ...options }, context }) => paymentService.cancelOrder(context.shop.id, id, options, db)),

  refund: write
    .route({ method: 'POST', path: '/admin/orders/{id}/refund' })
    .output(orderOutput)
    .input(z.object({ id: z.uuid() }).and(refundOrderInput))
    // Part of what the order took goes back and the order stays open. Paid through a payments app: the refund is sent
    // to it and the order shows partially refunded (or refunded) once it confirms
    .handler(({ input: { id, ...refund }, context }) => {
      const author = (context as { user?: { email?: string } }).user?.email ?? null
      return paymentService.refundOrder(context.shop.id, id, { ...refund, author }, db)
    }),

  // SoftoChain: bKash Personal (Send Money). The buyer's sender number and TrxID, and staff's verdict after checking
  // their bKash app: verified marks the order paid (the paid email goes out), rejected leaves it unpaid
  walletPayment: scoped('read_orders')
    .route({ method: 'GET', path: '/admin/orders/{id}/wallet-payment' })
    .output(walletPaymentOutput.nullable())
    .input(id)
    .handler(({ input, context }) => walletService.getForOrder(context.shop.id, input.id, db)),
  verifyWalletPayment: write
    .route({ method: 'POST', path: '/admin/orders/{id}/wallet-payment/verify' })
    .output(walletPaymentOutput)
    .input(id)
    .handler(({ input, context }) => {
      const reviewedBy = (context as { user?: { email?: string } }).user?.email ?? null
      return walletService.verify(context.shop.id, input.id, { reviewedBy }, db)
    }),
  rejectWalletPayment: write
    .route({ method: 'POST', path: '/admin/orders/{id}/wallet-payment/reject' })
    .output(walletPaymentOutput)
    .input(id.extend(walletRejectInput.shape))
    .handler(({ input, context }) => {
      const reviewedBy = (context as { user?: { email?: string } }).user?.email ?? null
      return walletService.reject(context.shop.id, input.id, { reviewedBy, reason: input.reason }, db)
    }),
}

// SoftoChain (WS-2): Settings → Payments → Cash on delivery (advance, limits, blocked phones) and an order's COD flags
export const codPolicy = {
  get: shopManager
    .route({ method: 'GET', path: '/admin/cod-policy' })
    .output(codPolicyOutput)
    .handler(({ context }) => codService.getPolicy(context.shop.id, db)),
  update: shopManager
    .route({ method: 'PUT', path: '/admin/cod-policy' })
    .output(codPolicyOutput)
    .input(codPolicyInput)
    .handler(async ({ input, context }) => ({ ...(await codService.setPolicy(context.shop.id, input, db)), saved: true })),
  orderRisk: scoped('read_orders')
    .route({ method: 'GET', path: '/admin/orders/{id}/cod-risk' })
    .output(orderRiskOutput.nullable())
    .input(id)
    .handler(({ input, context }) => codService.riskOf(context.shop.id, input.id, db)),
}
