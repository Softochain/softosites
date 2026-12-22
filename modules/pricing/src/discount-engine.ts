// The discount engine: which discounts apply to a cart, how they stack, and how much each takes off every line and
// the shipping. Pure (no DB, no Node APIs), so the storefront, the cart and the order all get the same answer.
// All amounts are integer minor units. Eligibility that needs the database (active, schedule, usage limits, per-customer
// limits) is decided before the engine runs; what is left here is about the cart itself.
//
// Rules (modeled on Shopify):
//  - A discount has a class: `product` (scoped to products/collections, or buy X get Y), `order` (whole cart) or `shipping`.
//  - Two discounts stack only when each one allows combining with the other's class (`combinesWith`). Otherwise the one
//    that saves the buyer more wins and the other is skipped with the reason `not_combinable`.
//  - Stacked discounts apply in order product → order → shipping, each on what the earlier ones left of a line.
//  - A scoped percentage / fixed discount only touches the lines in its scope; a fixed amount on products is per item.

export const DISCOUNT_CLASSES = ['product', 'order', 'shipping'] as const
export type DiscountClass = (typeof DISCOUNT_CLASSES)[number]

export interface BuyXGetY {
  /** Units the buyer must have in the "buy" scope for each set */
  buyQuantity: number
  /** Units given the discount for each set */
  getQuantity: number
  /** Percent off the "get" units: 100 = free */
  getPercent: number
  /** Where the "get" units come from. Absent = the same scope as the buy units. */
  getAppliesTo?: 'all' | 'products' | 'collections'
  getProductIds?: string[]
  getCollectionIds?: string[]
}

export interface EngineDiscount {
  /** The discounts row; absent for ad-hoc discounts (tests, manual orders) */
  id?: string
  /** What the buyer typed; null for automatic discounts */
  code: string | null
  title: string
  method: 'code' | 'automatic'
  type: 'percentage' | 'fixed_amount' | 'free_shipping' | 'buy_x_get_y'
  value: number
  appliesTo: 'all' | 'products' | 'collections'
  productIds: string[]
  collectionIds: string[]
  /** Minimum spend on the lines in scope (the whole cart when the scope is "all") */
  minSubtotalCents: number | null
  /** Minimum units in scope */
  minQuantity: number | null
  buyXGetY: BuyXGetY | null
  /** Free shipping only: ISO country codes it covers. Empty = everywhere. */
  countryCodes: string[]
  combinesWith: { product: boolean; order: boolean; shipping: boolean }
}

export interface EngineLine {
  productId: string | null
  /** Collections the product is in (for collection scopes) */
  collectionIds: string[]
  unitPriceCents: number
  quantity: number
}

export interface EngineContext {
  shippingCents: number
  /** ISO country of the shipping address; null while the buyer hasn't entered one */
  shippingCountry?: string | null
}

export type SkipReason =
  | 'minimum_subtotal'
  | 'minimum_quantity'
  | 'no_eligible_items'
  | 'not_combinable'
  | 'outside_shipping_zone'
  | 'no_shipping'

export interface AppliedDiscount {
  id: string | null
  code: string | null
  title: string
  method: 'code' | 'automatic'
  class: DiscountClass
  /** Taken off the lines */
  lineCents: number
  /** Taken off the shipping */
  shippingCents: number
  amountCents: number
}

export interface SkippedDiscount {
  id: string | null
  code: string | null
  title: string
  method: 'code' | 'automatic'
  reason: SkipReason
}

export interface EngineResult {
  applied: AppliedDiscount[]
  skipped: SkippedDiscount[]
  /** Per line, same order as the input */
  lineDiscountCents: number[]
  shippingDiscountCents: number
}

export const discountClass = (d: Pick<EngineDiscount, 'type' | 'appliesTo'>): DiscountClass =>
  d.type === 'free_shipping' ? 'shipping' : d.type === 'buy_x_get_y' || d.appliesTo !== 'all' ? 'product' : 'order'

/** Both discounts must allow the other's class */
export const canCombine = (a: EngineDiscount, b: EngineDiscount) =>
  a.combinesWith[discountClass(b)] && b.combinesWith[discountClass(a)]

export const DEFAULT_COMBINES = { product: false, order: false, shipping: false } as const

type Scope = { appliesTo: 'all' | 'products' | 'collections'; productIds: string[]; collectionIds: string[] }

const inScope = (line: EngineLine, scope: Scope) =>
  scope.appliesTo === 'all' ||
  (scope.appliesTo === 'products' && line.productId != null && scope.productIds.includes(line.productId)) ||
  (scope.appliesTo === 'collections' && line.collectionIds.some((c) => scope.collectionIds.includes(c)))

/** Whether a product (and its collections) is in a discount's scope; for showing the price on a product page */
export const productInScope = (d: Scope, productId: string, collectionIds: string[]) =>
  inScope({ productId, collectionIds, unitPriceCents: 0, quantity: 0 }, d)

// Splits `amount` across `weights` proportionally; remainders go to the largest fractions so the parts add up
export function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0)
  if (total === 0 || amount <= 0) return weights.map(() => 0)
  const exact = weights.map((w) => (amount * w) / total)
  const parts = exact.map(Math.floor)
  let left = amount - parts.reduce((a, b) => a + b, 0)
  const byFraction = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, i] of byFraction) {
    if (left <= 0) break
    parts[i] = (parts[i] ?? 0) + 1
    left -= 1
  }
  return parts
}

// What one discount takes off the lines, given what is still left of each line (`remaining`)
type Attempt = { lines: number[]; shipping: number } | { skip: SkipReason }

function attempt(d: EngineDiscount, lines: EngineLine[], remaining: number[], ctx: EngineContext): Attempt {
  if (d.type === 'free_shipping') {
    if (ctx.shippingCents <= 0) return { skip: 'no_shipping' }
    if (d.countryCodes.length) {
      const country = ctx.shippingCountry?.toUpperCase()
      if (!country || !d.countryCodes.some((c) => c.toUpperCase() === country)) return { skip: 'outside_shipping_zone' }
    }
    // A minimum applies to the whole cart for shipping discounts
    if (d.minSubtotalCents != null && lines.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0) < d.minSubtotalCents)
      return { skip: 'minimum_subtotal' }
    const units = lines.reduce((s, l) => s + l.quantity, 0)
    if (d.minQuantity != null && units < d.minQuantity) return { skip: 'minimum_quantity' }
    return { lines: lines.map(() => 0), shipping: ctx.shippingCents }
  }

  const eligible = lines.map((l, i) => (l.quantity > 0 && inScope(l, d) ? i : -1)).filter((i) => i >= 0)
  if (!eligible.length) return { skip: 'no_eligible_items' }
  const spend = eligible.reduce((s, i) => s + lines[i]!.unitPriceCents * lines[i]!.quantity, 0)
  const units = eligible.reduce((s, i) => s + lines[i]!.quantity, 0)
  if (d.minSubtotalCents != null && spend < d.minSubtotalCents) return { skip: 'minimum_subtotal' }
  if (d.minQuantity != null && units < d.minQuantity) return { skip: 'minimum_quantity' }

  const out = lines.map(() => 0)
  if (d.type === 'percentage') {
    const percent = Math.min(Math.max(d.value, 0), 100)
    for (const i of eligible) out[i] = Math.round((remaining[i]! * percent) / 100)
  } else if (d.type === 'fixed_amount') {
    if (d.appliesTo === 'all') {
      // Off the whole order, shared over the lines by what is left of them
      const total = remaining.reduce((a, b) => a + b, 0)
      const parts = allocate(Math.min(Math.max(d.value, 0), total), remaining)
      parts.forEach((p, i) => (out[i] = p))
    } else {
      // Off every unit in scope, never below free
      for (const i of eligible) out[i] = Math.min(Math.round(Math.max(d.value, 0)) * lines[i]!.quantity, remaining[i]!)
    }
  } else if (d.type === 'buy_x_get_y' && d.buyXGetY) {
    const b = d.buyXGetY
    const getScope: Scope = {
      appliesTo: b.getAppliesTo ?? d.appliesTo,
      productIds: b.getProductIds ?? d.productIds,
      collectionIds: b.getCollectionIds ?? d.collectionIds,
    }
    const sameScope = b.getAppliesTo == null || (getScope.appliesTo === d.appliesTo && eqSet(getScope, d))
    const getLines = sameScope ? eligible : lines.map((l, i) => (l.quantity > 0 && inScope(l, getScope) ? i : -1)).filter((i) => i >= 0)
    const buyUnits = units
    const getUnitsAvailable = getLines.reduce((s, i) => s + lines[i]!.quantity, 0)
    // Same pool: every set is buy + get units; separate pools: sets are limited by both
    const sets = sameScope
      ? Math.floor(buyUnits / (b.buyQuantity + b.getQuantity))
      : Math.min(Math.floor(buyUnits / b.buyQuantity), Math.floor(getUnitsAvailable / b.getQuantity))
    if (sets <= 0) return { skip: 'minimum_quantity' }
    // The cheapest units are the ones given away
    const pool = getLines
      .flatMap((i) => Array.from({ length: lines[i]!.quantity }, () => ({ i, unit: remaining[i]! / lines[i]!.quantity })))
      .sort((x, y) => x.unit - y.unit || x.i - y.i)
    const percent = Math.min(Math.max(b.getPercent, 0), 100)
    for (const unit of pool.slice(0, sets * b.getQuantity)) out[unit.i] = (out[unit.i] ?? 0) + (unit.unit * percent) / 100
    for (const i of getLines) out[i] = Math.min(Math.round(out[i]!), remaining[i]!)
  }
  return out.some((c) => c > 0) ? { lines: out, shipping: 0 } : { skip: 'no_eligible_items' }
}

const eqSet = (a: Scope, b: Scope) =>
  a.appliesTo === b.appliesTo &&
  a.productIds.length === b.productIds.length &&
  a.productIds.every((p) => b.productIds.includes(p)) &&
  a.collectionIds.length === b.collectionIds.length &&
  a.collectionIds.every((c) => b.collectionIds.includes(c))

const identity = (d: EngineDiscount) => ({ id: d.id ?? null, code: d.code, title: d.title, method: d.method })

/**
 * Decides which of `candidates` apply to these lines and what each takes off.
 * Candidates the buyer may not use at all (inactive, outside the schedule, over a usage limit) must be left out by the caller.
 */
export function evaluateDiscounts(candidates: EngineDiscount[], lines: EngineLine[], ctx: EngineContext): EngineResult {
  const lineTotals = lines.map((l) => l.unitPriceCents * l.quantity)
  const skipped: SkippedDiscount[] = []

  // 1. What each candidate would save on its own, on the untouched cart
  const eligible: { d: EngineDiscount; saves: number }[] = []
  for (const d of candidates) {
    const a = attempt(d, lines, lineTotals, ctx)
    if ('skip' in a) skipped.push({ ...identity(d), reason: a.skip })
    else eligible.push({ d, saves: a.lines.reduce((s, c) => s + c, 0) + a.shipping })
  }

  // 2. Best saving first (a typed code beats an automatic discount on a tie); keep what combines with what is kept
  eligible.sort(
    (x, y) =>
      y.saves - x.saves ||
      Number(y.d.method === 'code') - Number(x.d.method === 'code') ||
      (x.d.id ?? '').localeCompare(y.d.id ?? ''),
  )
  const picked: EngineDiscount[] = []
  for (const { d } of eligible) {
    if (picked.every((p) => canCombine(p, d))) picked.push(d)
    else skipped.push({ ...identity(d), reason: 'not_combinable' })
  }

  // 3. Apply product → order → shipping, each on what the earlier ones left
  const order = { product: 0, order: 1, shipping: 2 } as const
  picked.sort((x, y) => order[discountClass(x)] - order[discountClass(y)])
  const remaining = [...lineTotals]
  const lineDiscountCents = lines.map(() => 0)
  let shippingDiscountCents = 0
  const applied: AppliedDiscount[] = []
  for (const d of picked) {
    const a = attempt(d, lines, remaining, { ...ctx, shippingCents: ctx.shippingCents - shippingDiscountCents })
    if ('skip' in a) {
      // Earlier discounts used up what this one needed
      skipped.push({ ...identity(d), reason: a.skip })
      continue
    }
    a.lines.forEach((c, i) => {
      const take = Math.min(c, remaining[i]!)
      remaining[i]! -= take
      lineDiscountCents[i]! += take
    })
    shippingDiscountCents += a.shipping
    const lineCents = a.lines.reduce((s, c) => s + c, 0)
    applied.push({ ...identity(d), class: discountClass(d), lineCents, shippingCents: a.shipping, amountCents: lineCents + a.shipping })
  }
  return { applied, skipped, lineDiscountCents, shippingDiscountCents }
}

/**
 * The price a single unit of a product sells for after the automatic discounts that apply to one unit
 * (percentage and fixed amount, scoped to products or collections or the whole shop). For product pages and listings.
 * Quantity and spend conditions (minimum, buy X get Y) can't be known from one unit, so such discounts are left out.
 */
export function showcasePrice(
  automatic: EngineDiscount[],
  product: { id: string; collectionIds: string[] },
  unitPriceCents: number,
): { priceCents: number; discount: { id: string | null; title: string; label: string } | null } {
  let best: { saves: number; d: EngineDiscount } | null = null
  for (const d of automatic) {
    if (d.method !== 'automatic' || (d.type !== 'percentage' && d.type !== 'fixed_amount')) continue
    if (d.minSubtotalCents != null || d.minQuantity != null) continue
    if (!productInScope(d, product.id, product.collectionIds)) continue
    const saves =
      d.type === 'percentage'
        ? Math.round((unitPriceCents * Math.min(Math.max(d.value, 0), 100)) / 100)
        : Math.min(Math.max(d.value, 0), unitPriceCents)
    if (saves > 0 && (!best || saves > best.saves)) best = { saves, d }
  }
  if (!best) return { priceCents: unitPriceCents, discount: null }
  const { d } = best
  return {
    priceCents: unitPriceCents - best.saves,
    discount: { id: d.id ?? null, title: d.title, label: d.type === 'percentage' ? `${String(d.value)}% off` : 'Sale' },
  }
}
