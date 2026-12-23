// The cart maths of the POS screen, in the browser (served at /assets/cart.js) and in the app's tests: a copy of the
// rules ShopNex prices a POS sale with (modules/orders/src/pos-math.ts). The server's answer is what counts; this copy
// lets the counter show totals and change instantly and while offline. tests/cart.test.ts keeps the two in step.
// Plain JavaScript on purpose: the browser loads it as it is (types in cart.d.ts).

export const TENDER_METHODS = ['cash', 'card', 'bkash', 'due']
export const ROUNDING_STEPS = [0, 1, 5, 10]

const int = (n) => (Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0)

export function spread(amount, weights) {
  const total = weights.reduce((s, w) => s + w, 0)
  if (amount <= 0 || total <= 0) return weights.map(() => 0)
  const capped = Math.min(amount, total)
  const exact = weights.map((w) => (capped * w) / total)
  const parts = exact.map(Math.floor)
  let left = capped - parts.reduce((s, p) => s + p, 0)
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (const { i } of order) {
    if (left <= 0) break
    if (parts[i] < weights[i]) {
      parts[i]++
      left--
    }
  }
  return parts
}

export function taxOf(amountCents, tax) {
  const rate = tax?.ratePercent ?? 0
  if (!(rate > 0) || amountCents <= 0) return 0
  return tax.included ? Math.round((amountCents * rate) / (100 + rate)) : Math.round((amountCents * rate) / 100)
}

export const roundDown = (cents, step) => (step > 1 ? Math.floor(cents / step) * step : cents)

export function cartTotals(lines, opts = {}) {
  const gross = lines.map((l) => int(l.unitPriceCents) * int(l.quantity))
  const lineDisc = lines.map((l, i) => Math.min(int(l.discountCents), gross[i]))
  const net = gross.map((g, i) => g - lineDisc[i])
  const afterLines = net.reduce((s, n) => s + n, 0)
  const orderDiscountCents = Math.min(int(opts.orderDiscountCents), afterLines)
  const orderShare = spread(orderDiscountCents, net)
  const taxable = afterLines - orderDiscountCents
  const included = opts.tax?.included ?? true
  const taxCents = taxOf(taxable, opts.tax)
  const beforeRounding = taxable + (included ? 0 : taxCents)
  const totalCents = roundDown(beforeRounding, int(opts.roundingStepCents))
  const roundingCents = beforeRounding - totalCents
  const roundingShare = spread(
    roundingCents,
    net.map((n, i) => n - orderShare[i]),
  )
  const lineDiscountCents = lineDisc.map((d, i) => d + orderShare[i] + roundingShare[i])
  return {
    subtotalCents: gross.reduce((s, g) => s + g, 0),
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

/**
 * What the tenders come to against a total, without throwing (the screen shows it as the cashier types):
 * change from cash only; `error` names what the server would refuse.
 */
export function previewPayment(totalCents, tenders, allowDue) {
  const paid = tenders.filter((t) => t.method !== 'due' && int(t.amountCents) > 0)
  const cash = paid.filter((t) => t.method === 'cash').reduce((s, t) => s + int(t.amountCents), 0)
  const nonCash = paid.filter((t) => t.method !== 'cash').reduce((s, t) => s + int(t.amountCents), 0)
  const tenderedCents = cash + nonCash
  const changeCents = Math.max(0, tenderedCents - totalCents)
  const dueCents = Math.max(0, totalCents - tenderedCents)
  let error = null
  if (nonCash > totalCents) error = 'OVERPAID_NON_CASH'
  else if (dueCents > 0 && !allowDue) error = 'UNDERPAID'
  let changeLeft = changeCents
  const taken = paid
    .map((t) => {
      const back = t.method === 'cash' ? Math.min(changeLeft, int(t.amountCents)) : 0
      changeLeft -= back
      return { method: t.method, amountCents: int(t.amountCents) - back, reference: t.reference?.trim() || null }
    })
    .filter((t) => t.amountCents > 0)
  return { tenderedCents, changeCents, dueCents, taken, takenCents: tenderedCents - changeCents, error }
}

/** A client key for a sale: the server treats a repeat of the same key as the same sale (offline replays) */
export function newSaleKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
