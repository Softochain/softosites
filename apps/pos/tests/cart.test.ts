// The browser's copy of the cart maths (src/cart.js) must give the same answers as the rules ShopNex prices a POS sale
// with (modules/orders/src/pos-math.ts): totals, discounts, VAT, rounding, change and due.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { posTotals, settlePayment, PosPaymentError } from '../../../modules/orders/src/pos-math'
import { cartTotals, newSaleKey, previewPayment } from '../src/cart.js'

type Line = { unitPriceCents: number; quantity: number; discountCents?: number }
type Opts = { orderDiscountCents?: number; tax?: { ratePercent: number; included: boolean } | null; roundingStepCents?: number }

const CASES: [string, Line[], Opts][] = [
  ['one line', [{ unitPriceCents: 12_000, quantity: 1 }], {}],
  ['line discounts', [{ unitPriceCents: 12_000, quantity: 2, discountCents: 1_500 }, { unitPriceCents: 999, quantity: 3 }], {}],
  ['order discount spread by cost', [{ unitPriceCents: 10_000, quantity: 1 }, { unitPriceCents: 3_333, quantity: 3 }], { orderDiscountCents: 2_001 }],
  ['order discount bigger than the cart', [{ unitPriceCents: 500, quantity: 1 }], { orderDiscountCents: 9_999 }],
  ['VAT included', [{ unitPriceCents: 11_500, quantity: 1 }], { tax: { ratePercent: 15, included: true } }],
  ['VAT added', [{ unitPriceCents: 10_000, quantity: 2 }], { tax: { ratePercent: 7.5, included: false } }],
  ['rounding to ৳5', [{ unitPriceCents: 12_345, quantity: 1 }, { unitPriceCents: 678, quantity: 2 }], { roundingStepCents: 500 }],
  [
    'everything at once',
    [{ unitPriceCents: 45_050, quantity: 2, discountCents: 5_000 }, { unitPriceCents: 1_999, quantity: 7, discountCents: 99 }],
    { orderDiscountCents: 3_333, tax: { ratePercent: 15, included: false }, roundingStepCents: 1_000 },
  ],
  ['junk numbers count as 0', [{ unitPriceCents: -5, quantity: 2.7 }, { unitPriceCents: Number.NaN, quantity: 1 }], {}],
]

describe('cart.js matches the server', () => {
  for (const [name, lines, opts] of CASES) {
    test(name, () => assert.deepEqual(cartTotals(lines, opts), posTotals(lines, opts)))
  }

  test('the discounts and the total add back up to the subtotal (VAT included)', () => {
    const t = cartTotals([{ unitPriceCents: 33_333, quantity: 3, discountCents: 1 }], { orderDiscountCents: 777, roundingStepCents: 1_000 })
    assert.equal(t.subtotalCents - t.discountCents, t.totalCents)
    assert.equal(t.totalCents % 1_000, 0)
  })
})

describe('split payments and change', () => {
  const same = (total: number, tenders: Parameters<typeof settlePayment>[1], allowDue: boolean) => {
    const preview = previewPayment(total, tenders, allowDue)
    let server: ReturnType<typeof settlePayment> | null = null
    let code: string | null = null
    try {
      server = settlePayment(total, tenders, { allowDue })
    } catch (error) {
      code = (error as PosPaymentError).code
    }
    assert.equal(preview.error, code)
    if (server) {
      assert.deepEqual(
        { tenderedCents: preview.tenderedCents, changeCents: preview.changeCents, dueCents: preview.dueCents, taken: preview.taken, takenCents: preview.takenCents },
        server,
      )
    }
    return preview
  }

  test('cash over the total gives change, kept cash is net of it', () => {
    const p = same(43_000, [{ method: 'cash', amountCents: 50_000 }], false)
    assert.equal(p.changeCents, 7_000)
    assert.deepEqual(p.taken, [{ method: 'cash', amountCents: 43_000, reference: null }])
  })

  test('card plus bKash plus cash: change only from cash', () => {
    const p = same(
      100_000,
      [
        { method: 'card', amountCents: 40_000, reference: ' 4421 ' },
        { method: 'bkash', amountCents: 30_000, reference: 'TRX9A' },
        { method: 'cash', amountCents: 50_000 },
      ],
      false,
    )
    assert.equal(p.changeCents, 20_000)
    assert.deepEqual(p.taken, [
      { method: 'card', amountCents: 40_000, reference: '4421' },
      { method: 'bkash', amountCents: 30_000, reference: 'TRX9A' },
      { method: 'cash', amountCents: 30_000, reference: null },
    ])
  })

  test('cash that is all change is not kept at all', () => {
    const p = same(10_000, [{ method: 'card', amountCents: 10_000 }, { method: 'cash', amountCents: 500 }], false)
    assert.equal(p.changeCents, 500)
    assert.deepEqual(p.taken, [{ method: 'card', amountCents: 10_000, reference: null }])
  })

  test('short payment: due for a named customer, refused for a walk-in', () => {
    assert.equal(same(20_000, [{ method: 'cash', amountCents: 5_000 }, { method: 'due', amountCents: 15_000 }], true).dueCents, 15_000)
    assert.equal(same(20_000, [{ method: 'cash', amountCents: 5_000 }], false).error, 'UNDERPAID')
  })

  test('card or bKash over the total is refused (no change from a card)', () => {
    assert.equal(same(10_000, [{ method: 'bkash', amountCents: 12_000 }], true).error, 'OVERPAID_NON_CASH')
  })

  test('sale keys are 32 hex characters and do not repeat', () => {
    const keys = new Set(Array.from({ length: 200 }, newSaleKey))
    assert.equal(keys.size, 200)
    for (const k of keys) assert.match(k, /^[0-9a-f]{32}$/)
  })
})
