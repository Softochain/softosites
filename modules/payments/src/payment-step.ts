// SoftoChain (WS-2): the payment step, shared by the hosted checkout (modules/cart) and any other order form (landing
// pages, WhatsApp/Messenger orders). Two calls:
//
//   1. paymentStep.prepare(tx, { shopId, order, method })   inside the transaction that creates the order
//        Applies the shop's cash-on-delivery rules: records the COD decision and flags, or throws
//        PaymentError COD_NOT_ALLOWED (blocked phone, above the COD limit) so the transaction rolls back.
//   2. paymentStep.begin(shopId, orderId, { returnUrl, paymentMethodId }, conn)   after it commits
//        Starts what the buyer pays online now, if anything: the COD advance (through the advance method), or the
//        whole amount due when the chosen method is a payments app. Returns where to send the buyer.
//
// Neither call touches the cart: an order form only needs an order (orderService.create) and these two.
import type { Conn } from '@shopnex/db'
import { orders } from '@shopnex/orders/schema'
import { eq } from 'drizzle-orm'
import { applyCodPolicy, riskOf } from './cod'
import { PaymentError } from './payments.errors'
import type { PaymentMethod } from './payments.schema'
import { startPayment } from './sessions'
import { record as recordWallet, type WalletInput } from './wallet'

export type PrepareInput = {
  shopId: string
  order: { id: string; totalCents: number; shippingCents: number; phone: string | null; customerId: string | null }
  /** The method the buyer chose (undefined: the shop offers none) */
  method: (Pick<PaymentMethod, 'id' | 'provider' | 'name'> & Partial<Pick<PaymentMethod, 'kind' | 'walletNumber'>>) | undefined | null
  /** SoftoChain: bKash Personal orders, the buyer's sender number and TrxID (see wallet.ts) */
  wallet?: WalletInput | null
}

/** Step 1, in the order's transaction. Returns the COD decision, or null when the COD rules don't apply. */
export async function prepare(tx: Conn, input: PrepareInput) {
  if (!input.method) return null
  // SoftoChain: bKash Personal records the buyer's sender number and TrxID, or throws so the order rolls back
  if (input.method.kind === 'bkash_personal') {
    await recordWallet(tx, {
      shopId: input.shopId,
      order: input.order,
      method: { ...input.method, kind: input.method.kind, walletNumber: input.method.walletNumber ?? null },
      wallet: input.wallet,
    })
  }
  return applyCodPolicy(tx, {
    shopId: input.shopId,
    orderId: input.order.id,
    method: input.method,
    totalCents: input.order.totalCents,
    shippingCents: input.order.shippingCents,
    phone: input.order.phone,
    customerId: input.order.customerId,
  })
}

export type BeginResult = {
  /** Where to send the buyer to pay, or null when nothing is paid online now */
  paymentUrl: string | null
  /** Shown to the buyer when the online payment couldn't be started (they can retry from the order page) */
  paymentError: string | null
  /** The COD advance being paid now (0 when this isn't a COD advance) */
  advanceCents: number
}

/**
 * Step 2, after the order is committed. A COD order with an advance starts the advance payment; an order whose
 * gateway is a payments app starts the payment of what is due; anything else (plain COD, bank transfer, already
 * paid) has nothing to start.
 */
export async function begin(
  shopId: string,
  orderId: string,
  opts: { returnUrl: string; paymentMethodId?: string | null },
  conn: Conn,
): Promise<BeginResult> {
  const none = { paymentUrl: null, paymentError: null, advanceCents: 0 }
  const [order] = await conn
    .select({
      paymentGateway: orders.paymentGateway,
      financialStatus: orders.financialStatus,
      cancelledAt: orders.cancelledAt,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
  if (!order || order.cancelledAt) return none
  if (order.financialStatus !== 'pending' && order.financialStatus !== 'partially_paid') return none

  const risk = await riskOf(shopId, orderId, conn)
  const advance = risk?.decision === 'advance' && risk.advanceCents > 0 && risk.advanceMethodId ? risk : null
  // The advance is paid once: a partly paid COD order owes the rest in cash
  if (advance && order.financialStatus === 'partially_paid') return none
  if (!advance && (order.paymentGateway ?? 'manual') === 'manual') return none
  try {
    const session = await startPayment(
      shopId,
      orderId,
      advance
        ? { returnUrl: opts.returnUrl, paymentMethodId: advance.advanceMethodId!, amountCents: advance.advanceCents }
        : { returnUrl: opts.returnUrl, paymentMethodId: opts.paymentMethodId ?? undefined },
      conn,
    )
    return { paymentUrl: session.redirectUrl, paymentError: null, advanceCents: advance ? session.amountCents : 0 }
  } catch (error) {
    if (error instanceof PaymentError) return { ...none, paymentError: error.message }
    throw error
  }
}
