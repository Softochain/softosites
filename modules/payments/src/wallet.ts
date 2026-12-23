// SoftoChain: bKash Personal (Send Money). The buyer sends the order total to the shop's own bKash personal number and
// enters their sender number and the TrxID bKash gave them. The order is placed unpaid ("payment pending
// verification"); staff check the money arrived in their bKash app and verify (the order is marked as paid, which sends
// the paid email) or reject it (the order stays unpaid). Nothing here ever marks an order paid by itself.
import { and, desc, eq } from 'drizzle-orm'
import { bdMobile } from '@shopnex/customers/phone'
import type { Conn } from '@shopnex/db'
import { orderService } from '@shopnex/orders'
import { orders } from '@shopnex/orders/schema'
import { PaymentError } from './payments.errors'
import { walletPayments, type PaymentMethod, type WalletPayment } from './payments.schema'

/** A Bangladeshi mobile number as 01XXXXXXXXX (+880 / 880 prefixes, Bangla digits, spaces and dashes are accepted) */
export const normalizeBdMobile = (raw: string | null | undefined): string | null => bdMobile(raw)

/**
 * A bKash TrxID, upper-cased: 8 to 12 letters and digits (bKash issues 10, e.g. 9BG4R2KX7C) with at least one letter
 * (all digits is a phone number or an amount typed in the wrong box)
 */
export function normalizeTrxId(raw: string | null | undefined): string | null {
  const id = (raw ?? '').replace(/\s/g, '').toUpperCase()
  return /^[A-Z0-9]{8,12}$/.test(id) && /[A-Z]/.test(id) ? id : null
}

export type WalletInput = { senderNumber?: string | null; trxId?: string | null }

export function needsWallet(method: Pick<PaymentMethod, 'provider' | 'kind'> | null | undefined) {
  return !!method && method.provider === 'manual' && method.kind === 'bkash_personal'
}

/**
 * In the order's transaction: records what the buyer entered for a bKash Personal order. Throws WALLET_NOT_SET_UP,
 * INVALID_SENDER_NUMBER, INVALID_TRX_ID or TRX_ID_USED, rolling the order back. Does nothing for other methods.
 */
export async function record(
  tx: Conn,
  input: {
    shopId: string
    order: { id: string; totalCents: number; currency?: string }
    method: Pick<PaymentMethod, 'id' | 'provider' | 'kind' | 'walletNumber'> | null | undefined
    wallet?: WalletInput | null
  },
): Promise<WalletPayment | null> {
  const { method } = input
  if (!method || !needsWallet(method)) return null
  const walletNumber = normalizeBdMobile(method.walletNumber)
  if (!walletNumber) throw new PaymentError('WALLET_NOT_SET_UP', 'This payment method is not set up yet')
  const senderNumber = normalizeBdMobile(input.wallet?.senderNumber)
  if (!senderNumber)
    throw new PaymentError('INVALID_SENDER_NUMBER', 'Enter the bKash number you sent the money from (01XXXXXXXXX)')
  const trxId = normalizeTrxId(input.wallet?.trxId)
  if (!trxId)
    throw new PaymentError('INVALID_TRX_ID', 'Enter the TrxID from your bKash message (e.g. 9BG4R2KX7C)')
  const [used] = await tx
    .select({ id: walletPayments.id })
    .from(walletPayments)
    .where(and(eq(walletPayments.shopId, input.shopId), eq(walletPayments.trxId, trxId)))
  if (used) throw new PaymentError('TRX_ID_USED', 'This TrxID was already used for another order')
  const currency =
    input.order.currency ??
    (await tx.select({ currency: orders.currency }).from(orders).where(eq(orders.id, input.order.id)))[0]?.currency ??
    'BDT'
  // The unique index also refuses a TrxID two buyers submit at the same moment (the transaction then rolls back)
  const [row] = await tx
    .insert(walletPayments)
    .values({
      shopId: input.shopId,
      orderId: input.order.id,
      paymentMethodId: method.id,
      kind: 'bkash_personal',
      walletNumber,
      senderNumber,
      trxId,
      amountCents: input.order.totalCents,
      currency,
    })
    .returning()
  return row ?? null
}

export async function getForOrder(shopId: string, orderId: string, conn: Conn): Promise<WalletPayment | null> {
  const [row] = await conn
    .select()
    .from(walletPayments)
    .where(and(eq(walletPayments.shopId, shopId), eq(walletPayments.orderId, orderId)))
  return row ?? null
}

export async function listPending(shopId: string, conn: Conn): Promise<WalletPayment[]> {
  return conn
    .select()
    .from(walletPayments)
    .where(and(eq(walletPayments.shopId, shopId), eq(walletPayments.status, 'pending')))
    .orderBy(desc(walletPayments.createdAt))
}

// Only a pending proof can be reviewed, once
async function review(
  tx: Conn,
  shopId: string,
  orderId: string,
  patch: { status: 'verified' | 'rejected'; reviewedBy: string | null; rejectReason?: string | null },
) {
  const [row] = await tx
    .update(walletPayments)
    .set({ ...patch, reviewedAt: new Date() })
    .where(
      and(eq(walletPayments.shopId, shopId), eq(walletPayments.orderId, orderId), eq(walletPayments.status, 'pending')),
    )
    .returning()
  if (row) return row
  const existing = await getForOrder(shopId, orderId, tx)
  if (!existing) throw new PaymentError('WALLET_PAYMENT_NOT_FOUND', 'This order has no bKash payment to review')
  throw new PaymentError('WALLET_PAYMENT_REVIEWED', `This payment was already ${existing.status}`)
}

/** Staff saw the money in their bKash app: the proof is verified and the order marked as paid (the paid email goes out) */
export async function verify(shopId: string, orderId: string, opts: { reviewedBy: string | null }, conn: Conn) {
  return conn.transaction(async (tx) => {
    const proof = await review(tx, shopId, orderId, { status: 'verified', reviewedBy: opts.reviewedBy })
    await orderService.markAsPaid(shopId, orderId, tx)
    return proof
  })
}

/** The money never arrived (or the TrxID is wrong): the proof is rejected and the order stays unpaid */
export async function reject(
  shopId: string,
  orderId: string,
  opts: { reviewedBy: string | null; reason?: string | null },
  conn: Conn,
) {
  return conn.transaction((tx) =>
    review(tx, shopId, orderId, { status: 'rejected', reviewedBy: opts.reviewedBy, rejectReason: opts.reason ?? null }),
  )
}
