// Discount codes (admin: Discounts). Business logic only; every query is scoped by shopId.
// One code per order. Usage is recorded when an order is placed (see redeem), under the discount's row lock.
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import type { PricingDiscount } from './calculate'
import { PricingError } from './pricing.errors'
import { discounts, type Discount, type NewDiscount } from './pricing.schema'

export type DiscountInput = Pick<
  NewDiscount,
  | 'code'
  | 'method'
  | 'title'
  | 'type'
  | 'value'
  | 'appliesTo'
  | 'productIds'
  | 'collectionIds'
  | 'minSubtotalCents'
  | 'minQuantity'
  | 'buyXGetY'
  | 'countryCodes'
  | 'usageLimit'
  | 'usageLimitPerCustomer'
  | 'oncePerCustomer'
  | 'combinesWithProduct'
  | 'combinesWithOrder'
  | 'combinesWithShipping'
  | 'active'
  | 'startsAt'
  | 'endsAt'
>

/** The discount as the pricing engine takes it */
export function toPricing(d: Discount): PricingDiscount {
  return {
    id: d.id,
    code: d.code,
    title: d.title || d.code || 'Discount',
    method: d.method,
    type: d.type,
    value: d.value,
    appliesTo: d.appliesTo,
    productIds: d.productIds,
    collectionIds: d.collectionIds,
    minSubtotalCents: d.minSubtotalCents,
    minQuantity: d.minQuantity,
    buyXGetY: d.buyXGetY,
    countryCodes: d.countryCodes,
    combinesWith: { product: d.combinesWithProduct, order: d.combinesWithOrder, shipping: d.combinesWithShipping },
  }
}

/** What buyers and staff call it */
export const label = (d: Pick<Discount, 'title' | 'code'>) => d.title || d.code || 'Discount'

const byCode = (shopId: string, code: string) =>
  and(eq(discounts.shopId, shopId), sql`lower(${discounts.code}) = ${code.trim().toLowerCase()}`)

export async function list(shopId: string, conn: Conn) {
  return conn.select().from(discounts).where(eq(discounts.shopId, shopId)).orderBy(desc(discounts.createdAt))
}

export async function getById(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(discounts)
    .where(and(eq(discounts.shopId, shopId), eq(discounts.id, id)))
  return row ?? null
}

// Case-insensitive; null when the shop has no such code
export async function findByCode(shopId: string, code: string, conn: Conn) {
  const [row] = await conn.select().from(discounts).where(byCode(shopId, code))
  return row ?? null
}

// Cross-field rules the column types can't express. free_shipping carries no value.
function normalize<T extends Partial<DiscountInput>>(d: T & Pick<DiscountInput, 'type' | 'value'>): T {
  const method = d.method ?? 'code'
  if (method === 'code' && !d.code?.trim()) {
    throw new PricingError('INVALID_DISCOUNT', 'A discount code needs a code')
  }
  if (method === 'automatic' && !d.title?.trim()) {
    throw new PricingError('INVALID_DISCOUNT', 'An automatic discount needs a title buyers can see')
  }
  if (d.type === 'percentage' && (d.value == null || d.value < 1 || d.value > 100)) {
    throw new PricingError('INVALID_DISCOUNT', 'A percentage discount takes a value from 1 to 100')
  }
  if (d.type === 'fixed_amount' && (d.value == null || d.value < 1)) {
    throw new PricingError('INVALID_DISCOUNT', 'A fixed amount discount takes a value above 0')
  }
  if (d.startsAt && d.endsAt && d.endsAt <= d.startsAt) {
    throw new PricingError('INVALID_DISCOUNT', 'The end date must be after the start date')
  }
  const scope = d.appliesTo ?? 'all'
  if (d.type === 'free_shipping' && scope !== 'all') {
    throw new PricingError('INVALID_DISCOUNT', 'Free shipping applies to the whole order, not to products')
  }
  if (scope === 'products' && !d.productIds?.length) {
    throw new PricingError('INVALID_DISCOUNT', 'Choose at least one product')
  }
  if (scope === 'collections' && !d.collectionIds?.length) {
    throw new PricingError('INVALID_DISCOUNT', 'Choose at least one collection')
  }
  if (d.type === 'buy_x_get_y') {
    const b = d.buyXGetY
    if (!b || b.buyQuantity < 1 || b.getQuantity < 1 || b.getPercent < 1 || b.getPercent > 100) {
      throw new PricingError(
        'INVALID_DISCOUNT',
        'Buy X get Y needs a buy quantity, a get quantity and a percent off from 1 to 100',
      )
    }
  }
  if (d.countryCodes?.length && d.type !== 'free_shipping') {
    throw new PricingError('INVALID_DISCOUNT', 'Only free shipping can be limited to countries')
  }
  for (const key of ['minSubtotalCents', 'minQuantity', 'usageLimit', 'usageLimitPerCustomer'] as const) {
    if (d[key] != null && d[key]! < (key === 'minSubtotalCents' ? 0 : 1)) {
      throw new PricingError('INVALID_DISCOUNT', `${key} is too small`)
    }
  }
  return {
    ...d,
    method,
    code: method === 'automatic' ? null : d.code?.trim(),
    title: d.title?.trim() || null,
    value: d.type === 'free_shipping' || d.type === 'buy_x_get_y' ? 0 : d.value,
    buyXGetY: d.type === 'buy_x_get_y' ? d.buyXGetY : null,
    countryCodes: (d.countryCodes ?? []).map((c) => c.toUpperCase()),
  }
}

async function assertCodeFree(conn: Conn, shopId: string, code: string | null | undefined, exceptId?: string) {
  if (!code) return
  const existing = await findByCode(shopId, code, conn)
  if (existing && existing.id !== exceptId) {
    throw new PricingError('CODE_TAKEN', `Code "${code.trim()}" is already used by another discount`)
  }
}

export async function create(shopId: string, input: DiscountInput, conn: Conn) {
  const values = normalize(input)
  return conn.transaction(async (tx) => {
    await assertCodeFree(tx, shopId, values.code)
    const [row] = await tx
      .insert(discounts)
      .values({ ...values, shopId })
      .returning()
    if (!row) throw new Error('The discount was not saved')
    return row
  })
}

// Returns null when the discount isn't in this shop
export async function update(shopId: string, id: string, patch: Partial<DiscountInput>, conn: Conn) {
  return conn.transaction(async (tx) => {
    const current = await getById(shopId, id, tx)
    if (!current) return null
    const values = normalize({ ...current, ...patch })
    if (patch.code !== undefined || patch.method !== undefined) await assertCodeFree(tx, shopId, values.code, id)
    const [row] = await tx
      .update(discounts)
      .set({
        method: values.method,
        code: values.code,
        title: values.title,
        type: values.type,
        value: values.value,
        appliesTo: values.appliesTo,
        productIds: values.productIds,
        collectionIds: values.collectionIds,
        minSubtotalCents: values.minSubtotalCents,
        minQuantity: values.minQuantity,
        buyXGetY: values.buyXGetY,
        countryCodes: values.countryCodes,
        usageLimit: values.usageLimit,
        usageLimitPerCustomer: values.usageLimitPerCustomer,
        oncePerCustomer: values.oncePerCustomer,
        combinesWithProduct: values.combinesWithProduct,
        combinesWithOrder: values.combinesWithOrder,
        combinesWithShipping: values.combinesWithShipping,
        active: values.active,
        startsAt: values.startsAt,
        endsAt: values.endsAt,
        updatedAt: new Date(),
      })
      .where(eq(discounts.id, id))
      .returning()
    return row ?? null
  })
}

// Orders keep the code (discountCodes snapshot); their redemption rows go with the discount
export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(discounts)
    .where(and(eq(discounts.shopId, shopId), eq(discounts.id, id)))
    .returning()
  return row ?? null
}

export async function removeMany(shopId: string, ids: string[], conn: Conn) {
  if (!ids.length) return 0
  const deleted = await conn
    .delete(discounts)
    .where(and(eq(discounts.shopId, shopId), inArray(discounts.id, ids)))
    .returning({ id: discounts.id })
  return deleted.length
}

/** Why a discount can't be used right now (null = it can). Not about the cart: see the engine's minimums and scope. */
export function unavailableReason(d: Discount, now = new Date()): string | null {
  const name = d.code ?? d.title ?? 'Discount'
  if (!d.active || (d.startsAt && d.startsAt > now) || (d.endsAt && d.endsAt <= now)) {
    return `Discount code "${name}" isn't active`
  }
  if (d.usageLimit != null && d.usageCount >= d.usageLimit) return `Discount code "${name}" has reached its usage limit`
  return null
}

/** Uses per customer allowed (null = no limit): "once per customer" is a limit of one */
export const perCustomerLimit = (d: Pick<Discount, 'oncePerCustomer' | 'usageLimitPerCustomer'>) =>
  d.oncePerCustomer ? Math.min(1, d.usageLimitPerCustomer ?? 1) : d.usageLimitPerCustomer

// The automatic discounts that are on now (active, in their schedule, not used up)
const automaticNow = (shopId: string, now: Date) =>
  and(
    eq(discounts.shopId, shopId),
    eq(discounts.method, 'automatic'),
    eq(discounts.active, true),
    or(isNull(discounts.startsAt), lte(discounts.startsAt, now)),
    or(isNull(discounts.endsAt), sql`${discounts.endsAt} > ${now}`),
    or(isNull(discounts.usageLimit), sql`${discounts.usageCount} < ${discounts.usageLimit}`),
  )

/** The automatic discounts running now, for the storefront (product pages) and the cart */
export async function activeAutomatic(shopId: string, conn: Conn, now = new Date()) {
  return conn.select().from(discounts).where(automaticNow(shopId, now)).orderBy(discounts.createdAt)
}

/**
 * What a cart may be priced with: the code the buyer entered (when usable now) and every automatic discount running now.
 * Limits that need the customer (once / N per customer) are checked when the order is placed. `reason` says why the code
 * isn't in the list. Pass the lists to calculate() with the cart's lineItems.
 */
export async function forCart(shopId: string, code: string | null | undefined, conn: Conn, now = new Date()) {
  const [found, automatic] = await Promise.all([
    code?.trim() ? findByCode(shopId, code, conn) : null,
    activeAutomatic(shopId, conn, now),
  ])
  const usable = found && found.method === 'code' && !unavailableReason(found, now) ? found : null
  return {
    code: usable,
    reason: code?.trim() && !usable ? (found ? unavailableReason(found, now) : `Discount code "${code.trim()}" isn't valid`) : null,
    discounts: [...(usable ? [toPricing(usable)] : []), ...automatic.map(toPricing)],
  }
}

type Redeemed = (discountId: string, customerId: string) => Promise<number>

const overCustomerLimit = async (d: Discount, customerId: string | null, uses: Redeemed) => {
  const limit = perCustomerLimit(d)
  return limit != null && customerId != null && (await uses(d.id, customerId)) >= limit
}

/**
 * For placing an order: locks the discount rows (concurrent orders using a discount queue here, so the usage limits hold),
 * then checks them. A typed code that can't be used is an error; an automatic discount that can't be used is just left out.
 * `uses` answers "how many times did this customer use it": the record of a use belongs to orders, not to pricing.
 */
export async function resolveForOrder(
  tx: Conn,
  shopId: string,
  code: string | null | undefined,
  customerId: string | null,
  uses: Redeemed,
): Promise<{ discounts: Discount[]; error: string | null }> {
  const now = new Date()
  const chosen: Discount[] = []
  let error: string | null = null
  if (code?.trim()) {
    const [found] = await tx.select().from(discounts).where(byCode(shopId, code)).for('update')
    if (!found || found.method !== 'code') error = `Discount code "${code.trim()}" isn't valid`
    else error = unavailableReason(found, now)
    if (!error && found && (await overCustomerLimit(found, customerId, uses)))
      error = `Discount code "${found.code}" was already used`
    if (!error && found) chosen.push(found)
  }
  // Locked in id order so two orders locking the same discounts can't deadlock
  const automatic = await tx.select().from(discounts).where(automaticNow(shopId, now)).orderBy(discounts.id).for('update')
  for (const d of automatic) if (!(await overCustomerLimit(d, customerId, uses))) chosen.push(d)
  return { discounts: chosen, error }
}

// For placing an order: locks the discount row, then checks it. Returns the discount or why it can't be used.
// Kept for callers that deal with one typed code.
export async function checkForOrder(
  tx: Conn,
  shopId: string,
  code: string,
  customerId: string | null,
  uses: Redeemed,
): Promise<{ discount: Discount; error: null } | { discount: null; error: string }> {
  const { discounts: found, error } = await resolveForOrder(tx, shopId, code, customerId, uses)
  const typed = found.find((d) => d.method === 'code')
  return error || !typed ? { discount: null, error: error ?? `Discount code "${code.trim()}" isn't valid` } : { discount: typed, error: null }
}

// Counts the use, in the order's transaction (after the discount was locked). Orders records who used it.
export async function redeem(tx: Conn, discount: Pick<Discount, 'id'>) {
  await tx
    .update(discounts)
    .set({ usageCount: sql`${discounts.usageCount} + 1` })
    .where(eq(discounts.id, discount.id))
}
