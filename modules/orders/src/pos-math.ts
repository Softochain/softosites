// SoftoChain POS: the money maths of a point-of-sale cart. Pure functions, no database: the POS service prices with them
// and the POS app's screen previews with a copy of the same rules (apps/pos/src/cart.ts, kept in step by its tests).
//
// Order of operations (all integers, in the shop currency's minor unit):
//   1. each line: unit price × quantity, minus its line discount (capped at the line)
//   2. the order discount (capped at what is left), spread over the lines in proportion to what each still costs
//   3. VAT on what is left: taken out of it (prices include VAT) or added on top
//   4. cash rounding: the total rounded down to the step (e.g. ৳1, ৳5, ৳10), the difference recorded as a discount
//   5. tenders: cash may be over-tendered (change is given from cash only); "due" is what the customer still owes

export const POS_TENDER_METHODS = ['cash', 'card', 'bkash', 'due'] as const
export type PosTenderMethod = (typeof POS_TENDER_METHODS)[number]

export type PosLineInput = { unitPriceCents: number; quantity: number; discountCents?: number }
export type PosTax = { ratePercent: number; included: boolean }
export type PosTender = { method: PosTenderMethod; amountCents: number; reference?: string | null }

export type PosTotals = {
  subtotalCents: number
  /** Per line: its line discount plus its share of the order discount and rounding */
  lineDiscountCents: number[]
  lineDiscountTotalCents: number
  orderDiscountCents: number
  roundingCents: number
  /** Every discount: lines + order + rounding */
  discountCents: number
  taxCents: number
  taxesIncluded: boolean
  totalCents: number
}

const int = (n: number | undefined) => (Number.isFinite(n) ? Math.max(0, Math.trunc(n!)) : 0)

/** Splits `amount` over `weights` in proportion (largest remainder), so the parts add up exactly; never more than each weight */
export function spread(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0)
  if (amount <= 0 || total <= 0) return weights.map(() => 0)
  const capped = Math.min(amount, total)
  const exact = weights.map((w) => (capped * w) / total)
  const parts = exact.map(Math.floor)
  let left = capped - parts.reduce((s, p) => s + p, 0)
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (const { i } of order) {
    if (left <= 0) break
    if (parts[i]! < weights[i]!) {
      parts[i]!++
      left--
    }
  }
  return parts
}

/** The VAT in an amount: inside it when prices include VAT, on top of it otherwise (rounded half up) */
export function taxOf(amountCents: number, tax: PosTax | null | undefined) {
  const rate = tax?.ratePercent ?? 0
  if (!(rate > 0) || amountCents <= 0) return 0
  return tax!.included
    ? Math.round((amountCents * rate) / (100 + rate))
    : Math.round((amountCents * rate) / 100)
}

/** The total rounded down to a multiple of `stepCents` (0 or 1: no rounding) */
export const roundDown = (cents: number, stepCents: number) =>
  stepCents > 1 ? Math.floor(cents / stepCents) * stepCents : cents

export function posTotals(
  lines: PosLineInput[],
  opts: { orderDiscountCents?: number; tax?: PosTax | null; roundingStepCents?: number } = {},
): PosTotals {
  const gross = lines.map((l) => int(l.unitPriceCents) * int(l.quantity))
  const lineDisc = lines.map((l, i) => Math.min(int(l.discountCents), gross[i]!))
  const net = gross.map((g, i) => g - lineDisc[i]!)
  const afterLines = net.reduce((s, n) => s + n, 0)
  const orderDiscountCents = Math.min(int(opts.orderDiscountCents), afterLines)
  const orderShare = spread(orderDiscountCents, net)
  const taxable = afterLines - orderDiscountCents
  const included = opts.tax?.included ?? true
  const taxCents = taxOf(taxable, opts.tax)
  const beforeRounding = taxable + (included ? 0 : taxCents)
  const totalCents = roundDown(beforeRounding, int(opts.roundingStepCents))
  const roundingCents = beforeRounding - totalCents
  // Rounding is a discount after tax: spread over what the lines still cost so refunds stay proportional
  const roundingShare = spread(
    roundingCents,
    net.map((n, i) => n - orderShare[i]!),
  )
  const lineDiscountCents = lineDisc.map((d, i) => d + orderShare[i]! + roundingShare[i]!)
  const subtotalCents = gross.reduce((s, g) => s + g, 0)
  return {
    subtotalCents,
    lineDiscountCents,
    lineDiscountTotalCents: lineDisc.reduce((s, d) => s + d, 0),
    orderDiscountCents,
    roundingCents,
    discountCents: lineDiscountCents.reduce((s, d) => s + d, 0),
    taxCents,
    taxesIncluded: included,
    totalCents,
  }
}

export type PosPayment = {
  /** Handed over by the customer, all tenders but due */
  tenderedCents: number
  /** Given back, from cash */
  changeCents: number
  /** Kept by the shop per method (cash net of change) */
  taken: { method: Exclude<PosTenderMethod, 'due'>; amountCents: number; reference: string | null }[]
  takenCents: number
  /** Still owed by the customer (credit) */
  dueCents: number
}

export class PosPaymentError extends Error {
  constructor(
    readonly code: 'UNDERPAID' | 'OVERPAID_NON_CASH' | 'INVALID_TENDER',
    message: string,
  ) {
    super(message)
  }
}

/**
 * Splits a payment: change comes only out of cash; the rest of what is not paid is due when the cart allows credit (a
 * named customer), otherwise it is refused. An explicit "due" tender just says how much is meant to stay owed.
 */
export function settlePayment(totalCents: number, tenders: PosTender[], opts: { allowDue: boolean }): PosPayment {
  for (const t of tenders) {
    if (!(POS_TENDER_METHODS as readonly string[]).includes(t.method) || !Number.isInteger(t.amountCents) || t.amountCents < 0) {
      throw new PosPaymentError('INVALID_TENDER', 'Each payment needs a method and a whole, non-negative amount')
    }
  }
  const paid = tenders.filter((t) => t.method !== 'due' && t.amountCents > 0)
  const cash = paid.filter((t) => t.method === 'cash').reduce((s, t) => s + t.amountCents, 0)
  const nonCash = paid.filter((t) => t.method !== 'cash').reduce((s, t) => s + t.amountCents, 0)
  if (nonCash > totalCents) {
    throw new PosPaymentError('OVERPAID_NON_CASH', 'Card and bKash payments cannot be more than the total (change is given in cash)')
  }
  const tenderedCents = cash + nonCash
  const changeCents = Math.max(0, tenderedCents - totalCents)
  const dueCents = Math.max(0, totalCents - tenderedCents)
  if (dueCents > 0 && !opts.allowDue) {
    throw new PosPaymentError('UNDERPAID', 'The payments do not cover the total (credit needs a named customer)')
  }
  // Change leaves the drawer: cash kept is cash handed over minus change (change never exceeds cash, see above)
  let changeLeft = changeCents
  const taken = paid.map((t) => {
    const back = t.method === 'cash' ? Math.min(changeLeft, t.amountCents) : 0
    changeLeft -= back
    return {
      method: t.method as Exclude<PosTenderMethod, 'due'>,
      amountCents: t.amountCents - back,
      reference: t.reference?.trim() || null,
    }
  })
  return {
    tenderedCents,
    changeCents,
    taken: taken.filter((t) => t.amountCents > 0),
    takenCents: tenderedCents - changeCents,
    dueCents,
  }
}

/** Steps a shop can round cash totals to, in whole currency units (0: none) */
export const POS_ROUNDING_STEPS = [0, 1, 5, 10] as const
