import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { sessionReport, type SaleRow, type ShopKey, type Store } from '../src/store'
import { testDatabase } from './db'

const shop: ShopKey = { instance: 'https://shop.example.com', shopId: 'default' }
const other: ShopKey = { instance: 'https://shop.example.com', shopId: 'second' }
let db: Awaited<ReturnType<typeof testDatabase>>
let store: Store

before(async () => {
  db = await testDatabase()
  store = db.store
})
beforeEach(() => db.reset())
after(() => db.close())

let n = 0
const sale = (sessionId: string | null, registerId: string, over: Partial<SaleRow> = {}) =>
  store.recordSale(shop, {
    clientKey: `key-${++n}-abcdef`,
    kind: 'sale',
    sessionId,
    registerId,
    orderId: crypto.randomUUID(),
    orderNumber: 1000 + n,
    cashier: 'Rahim',
    totalCents: 0,
    discountCents: 0,
    taxCents: 0,
    changeCents: 0,
    dueCents: 0,
    tenders: [],
    stockConflict: false,
    offline: false,
    ...over,
  })

describe('cash sessions', () => {
  test('one open session per register; X then Z with the counted cash', async () => {
    const register = await store.ensureRegister(shop)
    assert.equal(register.name, 'Counter 1')
    assert.equal((await store.ensureRegister(shop)).id, register.id, 'ensureRegister does not add a second one')
    const session = await store.startSession(shop, register.id, 50_000, 'Rahim')
    await assert.rejects(store.startSession(shop, register.id, 0, 'Karim'), { code: 'SESSION_OPEN' })

    // ৳430 cash (paid ৳500, ৳70 change), ৳1,000 card + bKash, ৳200 due; then a ৳150 cash return
    await sale(session.id, register.id, {
      totalCents: 43_000,
      changeCents: 7_000,
      tenders: [{ method: 'cash', amountCents: 43_000, reference: null }],
    })
    await sale(session.id, register.id, {
      totalCents: 100_000,
      discountCents: 5_000,
      taxCents: 13_043,
      tenders: [
        { method: 'card', amountCents: 60_000, reference: '4421' },
        { method: 'bkash', amountCents: 40_000, reference: 'TRX1' },
      ],
    })
    await sale(session.id, register.id, { totalCents: 20_000, dueCents: 20_000 })
    await sale(session.id, register.id, {
      kind: 'return',
      totalCents: 15_000,
      tenders: [{ method: 'cash', amountCents: 15_000, reference: null }],
    })
    await sale(null, register.id, {
      totalCents: 99_999,
      tenders: [{ method: 'cash', amountCents: 99_999, reference: null }],
    })

    const x = await store.xReport(shop, session.id)
    assert.equal(x.sales, 3)
    assert.equal(x.returns, 1)
    assert.equal(x.grossSalesCents, 163_000)
    assert.equal(x.refundsCents, 15_000)
    assert.equal(x.netSalesCents, 148_000)
    assert.equal(x.discountCents, 5_000)
    assert.equal(x.taxCents, 13_043)
    assert.equal(x.dueCents, 20_000)
    assert.deepEqual(x.byMethod, { cash: 28_000, card: 60_000, bkash: 40_000 })
    assert.equal(x.expectedCashCents, 78_000)
    assert.equal(x.overShortCents, null)

    const { session: closed, report } = await store.closeSession(shop, session.id, 77_500, 'Rahim', 'short by 5')
    assert.equal(closed.zNumber, 1)
    assert.equal(report.overShortCents, -500)
    assert.equal(report.countedCashCents, 77_500)
    await assert.rejects(store.closeSession(shop, session.id, 1, 'Rahim'), { code: 'NO_SESSION' })
    // The Z report is frozen: a late row does not change it
    await sale(session.id, register.id, {
      totalCents: 1,
      tenders: [{ method: 'cash', amountCents: 1, reference: null }],
    })
    assert.equal((await store.xReport(shop, session.id)).grossSalesCents, 163_000)

    // The next session on the register gets Z #2
    const second = await store.startSession(shop, register.id, 0, 'Karim')
    assert.equal((await store.closeSession(shop, second.id, 0, 'Karim')).session.zNumber, 2)
  })

  test('another shop cannot see or close the session', async () => {
    const register = await store.ensureRegister(shop)
    const session = await store.startSession(shop, register.id, 0, 'Rahim')
    await assert.rejects(store.closeSession(other, session.id, 0, 'x'), { code: 'NOT_FOUND' })
    await assert.rejects(store.startSession(other, register.id, 0, 'x'), { code: 'NOT_FOUND' })
    assert.deepEqual(await store.openSession(other), [])
  })

  test('a float must be a whole, non-negative amount', async () => {
    const register = await store.ensureRegister(shop)
    await assert.rejects(store.startSession(shop, register.id, -1, 'x'), { code: 'INVALID' })
    await assert.rejects(store.startSession(shop, register.id, 1.5, 'x'), { code: 'INVALID' })
  })

  test('sessionReport is pure: no rows, only the float', () => {
    const report = sessionReport(
      { id: 's', registerId: 'r', openingFloatCents: 1_000, openedAt: 1, closedAt: null } as never,
      [],
      900,
    )
    assert.equal(report.expectedCashCents, 1_000)
    assert.equal(report.overShortCents, -100)
  })
})

describe('the sale log', () => {
  test('a client key is recorded once: the second record returns the first', async () => {
    const register = await store.ensureRegister(shop)
    const first = await sale(null, register.id, { clientKey: 'same-key-123', totalCents: 500 })
    const again = await sale(null, register.id, { clientKey: 'same-key-123', totalCents: 999 })
    assert.equal(again.id, first.id)
    assert.equal(again.totalCents, 500)
    assert.equal((await store.recentSales(shop)).length, 1)
    // The same key in another shop is another sale
    assert.equal(await store.saleByKey(other, 'same-key-123'), null)
  })
})

describe('held carts', () => {
  test('a held cart is resumed once', async () => {
    const held = await store.holdCart(shop, {
      label: 'Table 4',
      cart: { lines: [{ variantId: 'v', quantity: 1 }] },
      user: 'Rahim',
    })
    assert.equal(held.label, 'Table 4')
    assert.equal((await store.heldCarts(shop)).length, 1)
    assert.equal(await store.resumeCart(other, held.id), null)
    const [a, b] = await Promise.all([store.resumeCart(shop, held.id), store.resumeCart(shop, held.id)])
    assert.equal([a, b].filter(Boolean).length, 1)
    assert.deepEqual(await store.heldCarts(shop), [])
  })

  test('an empty cart cannot be held', async () => {
    await assert.rejects(store.holdCart(shop, { label: '', cart: { lines: [] }, user: 'x' }), { code: 'INVALID' })
  })
})

describe('register limit', () => {
  test('saveRegister refuses an active register past maxActive, per shop; inactive ones do not count', async () => {
    await store.saveRegister(shop, { name: 'One' }, 2)
    await store.saveRegister(shop, { name: 'Two' }, 2)
    await assert.rejects(store.saveRegister(shop, { name: 'Three' }, 2), { code: 'LIMIT_REACHED' })
    await store.saveRegister(shop, { name: 'Spare', active: false }, 2)
    await store.saveRegister(other, { name: 'Other shop' }, 1)
    await assert.rejects(store.saveRegister(shop, { name: 'Four' }, 0), { code: 'LIMIT_REACHED' })
    await store.saveRegister(shop, { name: 'Five' }, null)
    assert.equal((await store.registers(shop)).length, 4)
  })
})
