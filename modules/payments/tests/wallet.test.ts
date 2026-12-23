// SoftoChain: bKash Personal (Send Money). The method needs the shop's own number; the buyer's sender number and TrxID
// are checked and recorded with the order, a TrxID is used once per shop, and only staff verification marks the order
// paid (rejecting leaves it unpaid). Real in-memory database.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { orders, orderTransactions } from '@shopnex/orders/schema'

const fx = await import('./fixtures')
const { db, SHOP } = fx
const { walletPayments } = await import('../src/payments.schema')
const methods = await import('../src/payment-methods')
const wallet = await import('../src/wallet')
const step = await import('../src/payment-step')
const { PaymentError } = await import('../src/payments.errors')
const { eq } = await import('drizzle-orm')

const refused = (code: string) => (e: unknown) => e instanceof PaymentError && e.code === code
const orderRow = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!
const proofs = () => db.select().from(walletPayments).where(eq(walletPayments.shopId, SHOP))

const bkash = () =>
  methods.create(
    SHOP,
    { name: 'bKash Personal', kind: 'bkash_personal', walletNumber: '+880 1863-984991', active: true },
    db,
  )

// Places an order the way checkout does: the order and the payment step in one transaction
async function place(method: Awaited<ReturnType<typeof bkash>>, input: { senderNumber?: string; trxId?: string } | null) {
  const o = await fx.order({ totalCents: 152_000, currency: 'BDT', phone: '01712345678' })
  return db.transaction(async (tx) => {
    await step.prepare(tx, { shopId: SHOP, order: { ...o, shippingCents: 0 }, method, wallet: input })
    return o
  })
}

before(async () => {
  await fx.prepareDatabase()
})
beforeEach(async () => {
  await db.delete(walletPayments)
  await fx.cleanup()
})
after(async () => {
  await fx.cleanup()
})

describe('formats (pure)', () => {
  test('sender numbers normalise to 01XXXXXXXXX; anything else is refused', () => {
    for (const n of ['01863984991', '+8801863984991', '8801863984991', '0186-398 4991', '০১৮৬৩৯৮৪৯৯১'])
      assert.equal(wallet.normalizeBdMobile(n), '01863984991', n)
    for (const n of ['0186398499', '01263984991', '+14155550100', '', null]) assert.equal(wallet.normalizeBdMobile(n), null)
  })
  test('TrxIDs: 8-12 letters and digits with a letter, upper-cased', () => {
    assert.equal(wallet.normalizeTrxId(' 9bg4r2kx7c '), '9BG4R2KX7C')
    assert.equal(wallet.normalizeTrxId('BHK3J5L9P1'), 'BHK3J5L9P1')
    for (const t of ['1234567890', 'ABC12', 'ABCDEFGHIJKLMN1', '9BG4-R2KX7C', "9BG4R2KX7C' OR 1=1", '', null])
      assert.equal(wallet.normalizeTrxId(t), null, String(t))
  })
})

describe('the method', () => {
  test('keeps the shop number as 01XXXXXXXXX, and refuses a bKash method without a valid number', async () => {
    const m = await bkash()
    assert.equal(m.kind, 'bkash_personal')
    assert.equal(m.walletNumber, '01863984991')
    await assert.rejects(
      methods.create(SHOP, { name: 'bKash', kind: 'bkash_personal', walletNumber: '123' }, db),
      refused('WALLET_NOT_SET_UP'),
    )
    await assert.rejects(methods.update(SHOP, m.id, { walletNumber: null }, db), refused('WALLET_NOT_SET_UP'))
    // A standard method keeps no number
    const plain = await methods.create(SHOP, { name: 'Bank transfer', walletNumber: '01863984991' }, db)
    assert.equal(plain.kind, 'standard')
    assert.equal(plain.walletNumber, null)
    // Switching back to standard drops the number
    const back = await methods.update(SHOP, m.id, { kind: 'standard' }, db)
    assert.equal(back?.walletNumber, null)
  })
})

describe('checkout', () => {
  test('records the proof and leaves the order unpaid ("payment pending verification")', async () => {
    const m = await bkash()
    const o = await place(m, { senderNumber: '01712 345678', trxId: '9bg4r2kx7c' })
    const [proof] = await proofs()
    assert.equal(proof?.orderId, o.id)
    assert.equal(proof?.status, 'pending')
    assert.equal(proof?.trxId, '9BG4R2KX7C')
    assert.equal(proof?.senderNumber, '01712345678')
    assert.equal(proof?.walletNumber, '01863984991')
    assert.equal(proof?.amountCents, 152_000)
    assert.equal((await orderRow(o.id)).financialStatus, 'pending')
  })

  test('a missing or malformed sender number or TrxID refuses the order (no proof is kept)', async () => {
    const m = await bkash()
    await assert.rejects(place(m, null), refused('INVALID_SENDER_NUMBER'))
    await assert.rejects(place(m, { senderNumber: '12345', trxId: '9BG4R2KX7C' }), refused('INVALID_SENDER_NUMBER'))
    await assert.rejects(place(m, { senderNumber: '01712345678', trxId: '' }), refused('INVALID_TRX_ID'))
    await assert.rejects(place(m, { senderNumber: '01712345678', trxId: '1234567890' }), refused('INVALID_TRX_ID'))
    assert.equal((await proofs()).length, 0)
  })

  test('a TrxID is used once per shop, whatever case it is typed in', async () => {
    const m = await bkash()
    await place(m, { senderNumber: '01712345678', trxId: 'AB12CD34EF' })
    await assert.rejects(place(m, { senderNumber: '01812345678', trxId: 'ab12cd34ef' }), refused('TRX_ID_USED'))
    assert.equal((await proofs()).length, 1)
  })

  test('other manual methods ask for nothing', async () => {
    const plain = await methods.create(SHOP, { name: 'Cash on delivery' }, db)
    await place(plain, null)
    assert.equal((await proofs()).length, 0)
  })
})

describe('staff review', () => {
  test('verify marks the order paid once, with a sale for the total; a second review is refused', async () => {
    const m = await bkash()
    const o = await place(m, { senderNumber: '01712345678', trxId: 'ZX98YW76VU' })
    const proof = await wallet.verify(SHOP, o.id, { reviewedBy: 'owner@example.com' }, db)
    assert.equal(proof.status, 'verified')
    assert.equal(proof.reviewedBy, 'owner@example.com')
    assert.equal((await orderRow(o.id)).financialStatus, 'paid')
    const sales = await db.select().from(orderTransactions).where(eq(orderTransactions.orderId, o.id))
    assert.deepEqual(
      sales.map((t) => [t.kind, t.status, t.amountCents]),
      [['sale', 'success', 152_000]],
    )
    await assert.rejects(wallet.verify(SHOP, o.id, { reviewedBy: null }, db), refused('WALLET_PAYMENT_REVIEWED'))
    await assert.rejects(wallet.reject(SHOP, o.id, { reviewedBy: null }, db), refused('WALLET_PAYMENT_REVIEWED'))
  })

  test('reject leaves the order unpaid and keeps the TrxID used', async () => {
    const m = await bkash()
    const o = await place(m, { senderNumber: '01712345678', trxId: 'QW12ER34TY' })
    const proof = await wallet.reject(SHOP, o.id, { reviewedBy: null, reason: 'No such payment' }, db)
    assert.equal(proof.status, 'rejected')
    assert.equal(proof.rejectReason, 'No such payment')
    assert.equal((await orderRow(o.id)).financialStatus, 'pending')
    await assert.rejects(place(m, { senderNumber: '01712345678', trxId: 'QW12ER34TY' }), refused('TRX_ID_USED'))
  })

  test("another shop's order, or one without a proof, can't be reviewed", async () => {
    const m = await bkash()
    const o = await place(m, { senderNumber: '01712345678', trxId: 'PL09OK87IJ' })
    await assert.rejects(wallet.verify('other-shop', o.id, { reviewedBy: null }, db), refused('WALLET_PAYMENT_NOT_FOUND'))
    const plain = await fx.order()
    await assert.rejects(wallet.verify(SHOP, plain.id, { reviewedBy: null }, db), refused('WALLET_PAYMENT_NOT_FOUND'))
    assert.equal((await orderRow(o.id)).financialStatus, 'pending')
  })
})
