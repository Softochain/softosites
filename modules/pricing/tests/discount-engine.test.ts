import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  allocate,
  evaluateDiscounts,
  showcasePrice,
  type EngineDiscount,
  type EngineLine,
} from '../src/discount-engine'

const SHIRT = 'p-shirt'
const MUG = 'p-mug'
const SUMMER = 'c-summer'

const line = (productId: string, unitPriceCents: number, quantity: number, collectionIds: string[] = []): EngineLine => ({
  productId,
  collectionIds,
  unitPriceCents,
  quantity,
})

const discount = (patch: Partial<EngineDiscount> = {}): EngineDiscount => ({
  id: patch.title ?? 'd',
  code: null,
  title: 'Sale',
  method: 'automatic',
  type: 'percentage',
  value: 10,
  appliesTo: 'all',
  productIds: [],
  collectionIds: [],
  minSubtotalCents: null,
  minQuantity: null,
  buyXGetY: null,
  countryCodes: [],
  combinesWith: { product: false, order: false, shipping: false },
  ...patch,
})

const ctx = { shippingCents: 0 }

describe('allocate', () => {
  test('parts always add up to the amount', () => {
    for (const [amount, weights] of [
      [100, [1, 1, 1]],
      [7, [3, 3, 3]],
      [1, [5, 5]],
    ] as const) {
      const parts = allocate(amount, [...weights])
      assert.equal(parts.reduce((a, b) => a + b, 0), amount)
    }
  })
  test('nothing to share gives zeros', () => {
    assert.deepEqual(allocate(0, [1, 2]), [0, 0])
    assert.deepEqual(allocate(10, [0, 0]), [0, 0])
  })
})

describe('scope', () => {
  const lines = [line(SHIRT, 2000, 1, [SUMMER]), line(MUG, 1000, 2)]

  test('a percentage scoped to products only touches those lines', () => {
    const r = evaluateDiscounts([discount({ appliesTo: 'products', productIds: [MUG], value: 50 })], lines, ctx)
    assert.deepEqual(r.lineDiscountCents, [0, 1000])
  })

  test('a percentage scoped to a collection looks at the line’s collections', () => {
    const r = evaluateDiscounts([discount({ appliesTo: 'collections', collectionIds: [SUMMER], value: 10 })], lines, ctx)
    assert.deepEqual(r.lineDiscountCents, [200, 0])
  })

  test('a scoped fixed amount is off every unit and never goes below free', () => {
    const r = evaluateDiscounts(
      [discount({ type: 'fixed_amount', value: 1500, appliesTo: 'products', productIds: [MUG] })],
      lines,
      ctx,
    )
    assert.deepEqual(r.lineDiscountCents, [0, 2000])
  })

  test('a whole-order fixed amount is shared over the lines and adds up exactly', () => {
    const r = evaluateDiscounts([discount({ type: 'fixed_amount', value: 301 })], lines, ctx)
    assert.equal(r.lineDiscountCents.reduce((a, b) => a + b, 0), 301)
  })

  test('a scope nothing in the cart matches is skipped', () => {
    const r = evaluateDiscounts([discount({ appliesTo: 'products', productIds: ['other'] })], lines, ctx)
    assert.deepEqual(r.skipped.map((s) => s.reason), ['no_eligible_items'])
    assert.equal(r.applied.length, 0)
  })
})

describe('minimums', () => {
  test('minimum spend counts only the lines in scope', () => {
    const lines = [line(SHIRT, 2000, 1), line(MUG, 1000, 1)]
    const d = discount({ appliesTo: 'products', productIds: [MUG], minSubtotalCents: 1500 })
    assert.deepEqual(evaluateDiscounts([d], lines, ctx).skipped.map((s) => s.reason), ['minimum_subtotal'])
    assert.equal(evaluateDiscounts([discount({ minSubtotalCents: 3000 })], lines, ctx).applied.length, 1)
  })

  test('minimum quantity counts units, not lines', () => {
    const d = discount({ minQuantity: 3 })
    assert.deepEqual(evaluateDiscounts([d], [line(SHIRT, 1000, 2)], ctx).skipped.map((s) => s.reason), ['minimum_quantity'])
    assert.equal(evaluateDiscounts([d], [line(SHIRT, 1000, 3)], ctx).lineDiscountCents[0], 300)
  })
})

describe('buy X get Y', () => {
  const bxgy = (patch: Partial<EngineDiscount['buyXGetY'] & object> = {}) =>
    discount({ type: 'buy_x_get_y', value: 0, buyXGetY: { buyQuantity: 2, getQuantity: 1, getPercent: 100, ...patch } })

  test('buy 2 get 1 free in the same scope gives the cheapest unit away', () => {
    const r = evaluateDiscounts([bxgy()], [line(SHIRT, 3000, 1), line(MUG, 1000, 2)], ctx)
    assert.deepEqual(r.lineDiscountCents, [0, 1000])
  })

  test('two units are not enough for a set of three', () => {
    const r = evaluateDiscounts([bxgy()], [line(MUG, 1000, 2)], ctx)
    assert.deepEqual(r.skipped.map((s) => s.reason), ['minimum_quantity'])
  })

  test('six units make two sets', () => {
    const r = evaluateDiscounts([bxgy()], [line(MUG, 1000, 6)], ctx)
    assert.deepEqual(r.lineDiscountCents, [2000])
  })

  test('a partial percentage on the free units', () => {
    const r = evaluateDiscounts([bxgy({ getPercent: 50 })], [line(MUG, 1000, 3)], ctx)
    assert.deepEqual(r.lineDiscountCents, [500])
  })

  test('buy from one product, get another', () => {
    const d = discount({
      type: 'buy_x_get_y',
      value: 0,
      appliesTo: 'products',
      productIds: [SHIRT],
      buyXGetY: { buyQuantity: 1, getQuantity: 1, getPercent: 100, getAppliesTo: 'products', getProductIds: [MUG] },
    })
    const r = evaluateDiscounts([d], [line(SHIRT, 2000, 1), line(MUG, 1000, 3)], ctx)
    assert.deepEqual(r.lineDiscountCents, [0, 1000])
    assert.deepEqual(evaluateDiscounts([d], [line(MUG, 1000, 3)], ctx).skipped.map((s) => s.reason), ['no_eligible_items'])
  })
})

describe('free shipping by zone', () => {
  const free = (patch: Partial<EngineDiscount> = {}) => discount({ type: 'free_shipping', value: 0, ...patch })
  const lines = [line(SHIRT, 5000, 1)]

  test('takes the whole shipping price off', () => {
    const r = evaluateDiscounts([free()], lines, { shippingCents: 700 })
    assert.equal(r.shippingDiscountCents, 700)
  })

  test('only inside its countries, case-insensitive', () => {
    const d = free({ countryCodes: ['bd'] })
    assert.equal(evaluateDiscounts([d], lines, { shippingCents: 700, shippingCountry: 'BD' }).shippingDiscountCents, 700)
    assert.deepEqual(
      evaluateDiscounts([d], lines, { shippingCents: 700, shippingCountry: 'IN' }).skipped.map((s) => s.reason),
      ['outside_shipping_zone'],
    )
    assert.deepEqual(
      evaluateDiscounts([d], lines, { shippingCents: 700, shippingCountry: null }).skipped.map((s) => s.reason),
      ['outside_shipping_zone'],
    )
  })

  test('with no shipping price yet it is skipped as no_shipping', () => {
    assert.deepEqual(evaluateDiscounts([free()], lines, ctx).skipped.map((s) => s.reason), ['no_shipping'])
  })

  test('a minimum spend applies to the whole cart', () => {
    const d = free({ minSubtotalCents: 6000 })
    assert.deepEqual(evaluateDiscounts([d], lines, { shippingCents: 700 }).skipped.map((s) => s.reason), ['minimum_subtotal'])
  })
})

describe('combining', () => {
  const lines = [line(SHIRT, 10_000, 1)]
  const all = { product: true, order: true, shipping: true }

  test('discounts that do not combine: the bigger saving wins, the other is skipped', () => {
    const small = discount({ title: 'small', value: 5 })
    const big = discount({ title: 'big', value: 20 })
    const r = evaluateDiscounts([small, big], lines, ctx)
    assert.deepEqual(r.applied.map((a) => a.title), ['big'])
    assert.deepEqual(r.skipped.map((s) => [s.title, s.reason]), [['small', 'not_combinable']])
    assert.equal(r.lineDiscountCents[0], 2000)
  })

  test('both must allow the other’s class', () => {
    const a = discount({ title: 'a', value: 10, combinesWith: all })
    const b = discount({ title: 'b', value: 10, combinesWith: { product: false, order: false, shipping: true } })
    assert.equal(evaluateDiscounts([a, b], lines, ctx).applied.length, 1)
  })

  test('stacked percentages apply on what the first one left', () => {
    const a = discount({ title: 'a', value: 10, combinesWith: all })
    const b = discount({ title: 'b', value: 10, combinesWith: all })
    const r = evaluateDiscounts([a, b], lines, ctx)
    assert.equal(r.applied.length, 2)
    assert.equal(r.lineDiscountCents[0], 1900)
  })

  test('product discounts run before the order discount', () => {
    const product = discount({ title: 'product', appliesTo: 'products', productIds: [SHIRT], value: 50, combinesWith: all })
    const order = discount({ title: 'order', value: 10, combinesWith: all })
    const r = evaluateDiscounts([order, product], lines, ctx)
    assert.deepEqual(r.applied.map((a) => a.title), ['product', 'order'])
    assert.equal(r.lineDiscountCents[0], 5000 + 500)
  })

  test('free shipping stacks with a product discount when both allow it', () => {
    const product = discount({ title: 'product', value: 10, appliesTo: 'products', productIds: [SHIRT], combinesWith: all })
    const ship = discount({ title: 'ship', type: 'free_shipping', value: 0, combinesWith: all })
    const r = evaluateDiscounts([product, ship], lines, { shippingCents: 500 })
    assert.equal(r.shippingDiscountCents, 500)
    assert.equal(r.lineDiscountCents[0], 1000)
  })

  test('a typed code wins a tie against an automatic discount', () => {
    const auto = discount({ title: 'auto', value: 10 })
    const code = discount({ title: 'code', method: 'code', code: 'SAVE', value: 10 })
    const r = evaluateDiscounts([auto, code], lines, ctx)
    assert.deepEqual(r.applied.map((a) => a.title), ['code'])
  })

  test('discounts never take more than the line is worth', () => {
    const a = discount({ title: 'a', type: 'fixed_amount', value: 9000, combinesWith: all })
    const b = discount({ title: 'b', type: 'fixed_amount', value: 9000, combinesWith: all })
    const r = evaluateDiscounts([a, b], lines, ctx)
    assert.equal(r.lineDiscountCents[0], 10_000)
  })
})

describe('rounding', () => {
  test('a percentage is rounded per line', () => {
    const r = evaluateDiscounts([discount({ value: 33 })], [line(SHIRT, 999, 1), line(MUG, 999, 1)], ctx)
    assert.deepEqual(r.lineDiscountCents, [330, 330])
  })
})

describe('showcasePrice', () => {
  const product = { id: SHIRT, collectionIds: [SUMMER] }

  test('takes the best automatic discount for one unit', () => {
    const r = showcasePrice(
      [discount({ title: 'ten', value: 10 }), discount({ title: 'thirty', value: 30, appliesTo: 'collections', collectionIds: [SUMMER] })],
      product,
      2000,
    )
    assert.equal(r.priceCents, 1400)
    assert.equal(r.discount?.title, 'thirty')
    assert.equal(r.discount?.label, '30% off')
  })

  test('leaves out codes, conditions and discounts for other products', () => {
    const list = [
      discount({ method: 'code', code: 'X' }),
      discount({ minQuantity: 2 }),
      discount({ type: 'buy_x_get_y' }),
      discount({ appliesTo: 'products', productIds: [MUG] }),
    ]
    assert.deepEqual(showcasePrice(list, product, 2000), { priceCents: 2000, discount: null })
  })

  test('a fixed amount never goes below free', () => {
    assert.equal(showcasePrice([discount({ type: 'fixed_amount', value: 5000 })], product, 2000).priceCents, 0)
  })
})
