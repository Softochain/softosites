// How an order uses a discount. Pricing owns the discount (its code, limits and usage count); orders owns the record
// that an order used it, so pricing never needs the orders or customers tables.
import { and, count, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { discountService } from '@shopnex/pricing'
import { discountRedemptions } from './orders.schema'

/** How many orders of this customer used the discount */
export async function timesRedeemed(conn: Conn, discountId: string, customerId: string) {
  const [row] = await conn
    .select({ n: count() })
    .from(discountRedemptions)
    .where(and(eq(discountRedemptions.discountId, discountId), eq(discountRedemptions.customerId, customerId)))
  return row?.n ?? 0
}

/** Whether this customer has already used the discount */
export const hasRedeemed = async (conn: Conn, discountId: string, customerId: string) =>
  (await timesRedeemed(conn, discountId, customerId)) > 0

/** For placing an order: locks the discount, then checks it (the code, its limits, uses per customer) */
export const checkDiscount = (tx: Conn, shopId: string, code: string, customerId: string | null) =>
  discountService.checkForOrder(tx, shopId, code, customerId, (discountId, customer) =>
    timesRedeemed(tx, discountId, customer),
  )

/**
 * For placing an order: the typed code (an error when it can't be used) and the automatic discounts running now, all
 * locked until commit so their usage limits hold under concurrent orders.
 */
export const resolveDiscounts = (tx: Conn, shopId: string, code: string | undefined, customerId: string | null) =>
  discountService.resolveForOrder(tx, shopId, code, customerId, (discountId, customer) =>
    timesRedeemed(tx, discountId, customer),
  )

/** Counts the use and records it, in the order's transaction (after the discount was locked) */
export async function redeemDiscount(
  tx: Conn,
  discount: Parameters<typeof discountService.redeem>[1],
  order: { id: string; customerId: string | null },
) {
  await discountService.redeem(tx, discount)
  await tx
    .insert(discountRedemptions)
    .values({ discountId: discount.id, orderId: order.id, customerId: order.customerId })
}
