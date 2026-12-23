// Order money math: discount allocation, tax and totals. Pure (no DB, no Node APIs) so the hosted
// checkout can show the same totals in the browser that the server charges.
// All amounts are integer minor units; rounding happens per line, as in Shopify.

import {
  DEFAULT_COMBINES,
  evaluateDiscounts,
  type AppliedDiscount,
  type EngineDiscount,
  type EngineLine,
  type SkippedDiscount,
} from './discount-engine'

// A discount as the cart and order carry it. Only code, type, value and minSubtotalCents are required, which is all a
// plain code discount needs; the rest (scope, automatic, buy X get Y, combining, zones) comes from the discounts table.
export interface PricingDiscount extends Partial<Omit<EngineDiscount, 'code' | 'type' | 'value' | 'minSubtotalCents'>> {
  code: string | null
  type: EngineDiscount['type']
  value: number
  minSubtotalCents: number | null
}

export const toEngine = (d: PricingDiscount): EngineDiscount => ({
  id: d.id,
  code: d.code,
  title: d.title ?? d.code ?? 'Discount',
  method: d.method ?? (d.code ? 'code' : 'automatic'),
  type: d.type,
  value: d.value,
  appliesTo: d.appliesTo ?? 'all',
  productIds: d.productIds ?? [],
  collectionIds: d.collectionIds ?? [],
  minSubtotalCents: d.minSubtotalCents,
  minQuantity: d.minQuantity ?? null,
  buyXGetY: d.buyXGetY ?? null,
  countryCodes: d.countryCodes ?? [],
  // A lone legacy code discount never needs to combine; two of them without settings don't stack
  combinesWith: d.combinesWith ?? { ...DEFAULT_COMBINES },
})

export interface PricingTaxRate {
  countryCode: string
  province: string | null
  name: string
  ratePercent: number
}

export interface PricingInput {
  /** Line totals (unit price × quantity), in order */
  lines: number[]
  shippingCents: number
  /** A discount the buyer is allowed to use (eligibility other than the minimum subtotal is checked elsewhere) */
  discount?: PricingDiscount | null
  /** Every discount the buyer may use now: the typed code and the automatic ones. Which apply and how they stack is
   *  decided by the discount engine. Used together with `discount`, both count. */
  discounts?: PricingDiscount[]
  /** What the lines are (product, collections, unit price, quantity): needed for discounts scoped to products or collections */
  lineItems?: Pick<EngineLine, 'productId' | 'collectionIds' | 'unitPriceCents' | 'quantity'>[]
  /** ISO country of the shipping address, for free shipping by zone */
  shippingCountry?: string | null
  /** The rate for the shipping address (see taxRateFor); null = no tax */
  taxRate?: Pick<PricingTaxRate, 'name' | 'ratePercent'> | null
  taxesIncluded: boolean
  taxShipping: boolean
}

export interface PricingResult {
  subtotalCents: number
  shippingCents: number
  /** Per line, same order as the input */
  lineDiscountCents: number[]
  shippingDiscountCents: number
  /** Line + shipping discounts */
  discountCents: number
  /** false when a typed code was given but the cart doesn't qualify for it (minimum, scope, zone) */
  discountApplicable: boolean
  /** The discounts that took money off, with their amounts */
  appliedDiscounts: AppliedDiscount[]
  /** The ones that didn't, with why */
  skippedDiscounts: SkippedDiscount[]
  taxCents: number
  taxLines: { title: string; ratePercent: number; amountCents: number }[]
  taxesIncluded: boolean
  totalCents: number
}

// Most specific rate for an address: province match (case-insensitive) beats the country-wide rate
export function taxRateFor<T extends Pick<PricingTaxRate, 'countryCode' | 'province'>>(
  rates: readonly T[],
  address: { countryCode: string; province?: string | null } | null | undefined,
): T | null {
  if (!address) return null
  const country = rates.filter((r) => r.countryCode === address.countryCode.toUpperCase())
  const province = address.province?.trim().toLowerCase()
  return (
    (province ? country.find((r) => r.province?.trim().toLowerCase() === province) : undefined) ??
    country.find((r) => r.province == null) ??
    null
  )
}

// Tax on `base`: added on top (exclusive) or the part of `base` that is tax (inclusive)
const taxOn = (base: number, ratePercent: number, included: boolean) =>
  Math.round(included ? (base * ratePercent) / (100 + ratePercent) : (base * ratePercent) / 100)

/** The tax on the lines (after their discounts) and, when the shop taxes it, on the shipping */
function taxFor(
  input: PricingInput,
  lineDiscountCents: number[],
  shippingDiscountCents: number,
): Pick<PricingResult, 'taxCents' | 'taxLines'> {
  const { taxRate } = input
  if (!taxRate || taxRate.ratePercent <= 0) return { taxCents: 0, taxLines: [] }
  const included = input.taxesIncluded
  let taxCents = input.lines.reduce(
    (sum, l, i) => sum + taxOn(l - (lineDiscountCents[i] ?? 0), taxRate.ratePercent, included),
    0,
  )
  if (input.taxShipping) taxCents += taxOn(input.shippingCents - shippingDiscountCents, taxRate.ratePercent, included)
  const taxLines =
    taxCents > 0 ? [{ title: taxRate.name, ratePercent: taxRate.ratePercent, amountCents: taxCents }] : []
  return { taxCents, taxLines }
}

export function calculate(input: PricingInput): PricingResult {
  const subtotalCents = input.lines.reduce((a, b) => a + b, 0)
  const given = [...(input.discount ? [input.discount] : []), ...(input.discounts ?? [])]
  // Without line details every line is one unit at its total, which is all a whole-order discount needs
  const items: EngineLine[] = input.lines.map((total, i) => ({
    productId: input.lineItems?.[i]?.productId ?? null,
    collectionIds: input.lineItems?.[i]?.collectionIds ?? [],
    unitPriceCents: input.lineItems ? input.lineItems[i]!.unitPriceCents : total,
    quantity: input.lineItems ? input.lineItems[i]!.quantity : 1,
  }))
  const result = evaluateDiscounts(given.map(toEngine), items, {
    shippingCents: input.shippingCents,
    shippingCountry: input.shippingCountry,
  })
  const { lineDiscountCents, shippingDiscountCents } = result
  const discountCents = lineDiscountCents.reduce((a, b) => a + b, 0) + shippingDiscountCents
  // A typed code that can't be used for this cart makes the order fail; losing to a better, non-combinable discount doesn't
  const discountApplicable = !result.skipped.some((s) => s.method === 'code' && s.reason !== 'not_combinable' && s.reason !== 'no_shipping')

  const { taxCents, taxLines } = taxFor(input, lineDiscountCents, shippingDiscountCents)

  return {
    subtotalCents,
    shippingCents: input.shippingCents,
    lineDiscountCents,
    shippingDiscountCents,
    discountCents,
    discountApplicable,
    appliedDiscounts: result.applied,
    skippedDiscounts: result.skipped,
    taxCents,
    taxLines,
    taxesIncluded: input.taxesIncluded,
    totalCents: subtotalCents + input.shippingCents - discountCents + (input.taxesIncluded ? 0 : taxCents),
  }
}

/** "20% off", "$5.00 off", "Free shipping" — `money` formats minor units */
export function describeDiscount(
  d: Pick<PricingDiscount, 'type' | 'value'> & Partial<Pick<PricingDiscount, 'buyXGetY'>>,
  money: (cents: number) => string,
) {
  return d.type === 'percentage'
    ? `${String(d.value)}% off`
    : d.type === 'fixed_amount'
      ? `${money(d.value)} off`
      : d.type === 'buy_x_get_y' && d.buyXGetY
        ? `Buy ${String(d.buyXGetY.buyQuantity)}, get ${String(d.buyXGetY.getQuantity)} ${d.buyXGetY.getPercent >= 100 ? 'free' : `at ${String(d.buyXGetY.getPercent)}% off`}`
        : 'Free shipping'
}
