// The POS cart maths without a database: line and order discounts, VAT in or on top, cash rounding, split payments and change.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { posTotals, roundDown, settlePayment, spread, taxOf, PosPaymentError } from '../src/pos-math'

describe('cart totals', () => {
  test('line discounts are capped at the line, the order discount is spread over what each line still costs', () => {
    const t = posTotals(
      [
        { unitPriceCents: 10_000, quantity: 2, discountCents: 1_000 }, // 200.00 - 10.00
        { unitPriceCents: 5_000, quantity: 1, discountCents: 9_999_999 }, // free (capped)
        { unitPriceCents: 3_000, quantity: 3 }, // 90.00
      ],
      { orderDiscountCents: 2_800 },
    )
    assert.equal(t.subtotalCents, 34_000)
    assert.equal(t.lineDiscountTotalCents, 6_000)
    assert.equal(t.orderDiscountCents, 2_800)
    // 19000 : 0 : 9000 of 2800 → 1900 / 0 / 900
    assert.deepEqual(t.lineDiscountCents, [1_000 + 1_900, 5_000, 900])
    assert.equal(t.discountCents, 8_800)
    assert.equal(t.totalCents, 25_200)
    assert.equal(t.taxCents, 0)
  })

  test('the order discount never goes past what is left', () => {
    const t = posTotals([{ unitPriceCents: 1_000, quantity: 1 }], { orderDiscountCents: 5_000 })
    assert.equal(t.orderDiscountCents, 1_000)
    assert.equal(t.totalCents, 0)
  })

  test('VAT included is taken out of the price; VAT on top is added', () => {
    const inc = posTotals([{ unitPriceCents: 11_500, quantity: 1 }], { tax: { ratePercent: 15, included: true } })
    assert.equal(inc.taxCents, 1_500)
    assert.equal(inc.totalCents, 11_500)
    const top = posTotals([{ unitPriceCents: 10_000, quantity: 1 }], { tax: { ratePercent: 15, included: false } })
    assert.equal(top.taxCents, 1_500)
    assert.equal(top.totalCents, 11_500)
    assert.equal(taxOf(0, { ratePercent: 15, included: false }), 0)
  })

  test('cash rounding rounds the total down and books the difference as a discount', () => {
    const t = posTotals([{ unitPriceCents: 12_345, quantity: 1 }], { roundingStepCents: 500 })
    assert.equal(t.totalCents, 12_000)
    assert.equal(t.roundingCents, 345)
    assert.equal(t.discountCents, 345)
    assert.equal(t.subtotalCents - t.discountCents, t.totalCents)
    assert.equal(roundDown(12_345, 0), 12_345)
    assert.equal(roundDown(12_345, 100), 12_300)
  })

  test('the parts of a spread always add up and never exceed their weight', () => {
    for (const [amount, weights] of [
      [100, [1, 1, 1]],
      [7, [3, 0, 5]],
      [1_000, [10, 20]],
    ] as [number, number[]][]) {
      const parts = spread(amount, weights)
      assert.equal(parts.reduce((s, p) => s + p, 0), Math.min(amount, weights.reduce((s, w) => s + w, 0)))
      parts.forEach((p, i) => assert.ok(p <= weights[i]!))
    }
  })
})

describe('split payments and change', () => {
  test('cash over the total gives change from cash', () => {
    const p = settlePayment(25_200, [{ method: 'cash', amountCents: 30_000 }], { allowDue: false })
    assert.equal(p.changeCents, 4_800)
    assert.equal(p.takenCents, 25_200)
    assert.deepEqual(p.taken, [{ method: 'cash', amountCents: 25_200, reference: null }])
    assert.equal(p.dueCents, 0)
  })

  test('bKash + cash: the wallet pays its part, the cash covers the rest with change', () => {
    const p = settlePayment(
      10_000,
      [
        { method: 'bkash', amountCents: 6_000, reference: ' TRX123 ' },
        { method: 'cash', amountCents: 5_000 },
      ],
      { allowDue: false },
    )
    assert.equal(p.changeCents, 1_000)
    assert.deepEqual(p.taken, [
      { method: 'bkash', amountCents: 6_000, reference: 'TRX123' },
      { method: 'cash', amountCents: 4_000, reference: null },
    ])
  })

  test('card or bKash can never be over the total (no change from a card)', () => {
    assert.throws(
      () => settlePayment(10_000, [{ method: 'card', amountCents: 12_000 }], { allowDue: false }),
      (e) => e instanceof PosPaymentError && e.code === 'OVERPAID_NON_CASH',
    )
  })

  test('short payments are credit (due) for a named customer and refused for a walk-in', () => {
    const p = settlePayment(10_000, [{ method: 'cash', amountCents: 4_000 }, { method: 'due', amountCents: 6_000 }], {
      allowDue: true,
    })
    assert.equal(p.dueCents, 6_000)
    assert.equal(p.takenCents, 4_000)
    assert.throws(
      () => settlePayment(10_000, [{ method: 'cash', amountCents: 4_000 }], { allowDue: false }),
      (e) => e instanceof PosPaymentError && e.code === 'UNDERPAID',
    )
    assert.throws(
      () => settlePayment(10_000, [{ method: 'cash', amountCents: -1 }], { allowDue: true }),
      (e) => e instanceof PosPaymentError && e.code === 'INVALID_TENDER',
    )
  })

  test('a free cart needs no payment', () => {
    const p = settlePayment(0, [], { allowDue: false })
    assert.equal(p.takenCents, 0)
    assert.equal(p.dueCents, 0)
  })
})
