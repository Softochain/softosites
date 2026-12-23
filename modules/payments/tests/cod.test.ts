// SoftoChain (WS-2): cash-on-delivery rules (advance maths, risk flags, block list, COD limit), the shared payment
// step (COD advance through a payments app, partly paid order), amounts checked on resolve, and the reconciliation
// sweep for sessions whose provider never called back. Real in-memory database, fake app on localhost.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { orders, orderTransactions } from '@shopnex/orders/schema'
import type { CodRules } from '../src/cod'

const fx = await import('./fixtures')
const { db, SHOP, received } = fx
const { paymentMethods, paymentSessions, codPolicies, orderRiskAssessments } = await import('../src/payments.schema')
const { bindConn } = await import('@shopnex/kit')
const rawSessions = await import('../src/sessions')
const sessions = bindConn(rawSessions, db)
const cod = await import('../src/cod')
const step = await import('../src/payment-step')
const { PaymentError } = await import('../src/payments.errors')
const { eq } = await import('drizzle-orm')

const { assessCod, normalizeBdPhone, percentOf } = cod
const returnUrl = 'https://shop.test/thanks'
const refused = (code: string) => (e: unknown) => e instanceof PaymentError && e.code === code
const orderRow = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!

const rules = (patch: Partial<CodRules> = {}): CodRules => ({
  advanceMode: 'none',
  advancePercent: 0,
  advanceFixedCents: 0,
  maxCodCents: null,
  requireAdvanceFirstOrder: false,
  requireAdvanceAboveCents: null,
  blockedPhones: [],
  ...patch,
})
const buyer = { totalCents: 150_000, shippingCents: 12_000, phone: '01712-345678', firstOrder: false }

describe('COD maths (pure)', () => {
  test('Bangladeshi mobile numbers in every common form normalise to 8801XXXXXXXXX; others are null', () => {
    for (const n of ['01712345678', '+8801712345678', '8801712345678', '008801712345678', '017 1234-5678'])
      assert.equal(normalizeBdPhone(n), '8801712345678', n)
    for (const n of ['0171234567', '01212345678', '+14155550100', '', null]) assert.equal(normalizeBdPhone(n), null)
  })

  test('no advance mode: all cash on delivery', () => {
    assert.deepEqual(assessCod(rules(), buyer), {
      decision: 'cod',
      flags: [],
      advanceCents: 0,
      codCents: 150_000,
      phone: '8801712345678',
    })
  })

  test('delivery charge in advance: shipping online, the rest COD, and the two add up to the total', () => {
    const a = assessCod(rules({ advanceMode: 'delivery_charge' }), buyer)
    assert.equal(a.decision, 'advance')
    assert.equal(a.advanceCents, 12_000)
    assert.equal(a.codCents, 138_000)
    assert.equal(a.advanceCents + a.codCents, buyer.totalCents)
  })

  test('X% advance rounds up to the next poisha, never down; fixed advance never exceeds the total', () => {
    assert.equal(percentOf(99_999, 10), 10_000)
    const p = assessCod(rules({ advanceMode: 'percent', advancePercent: 15 }), { ...buyer, totalCents: 33_333 })
    assert.equal(p.advanceCents, 5_000) // 4999.95 → 5000
    assert.equal(p.codCents, 28_333)
    const f = assessCod(rules({ advanceMode: 'fixed', advanceFixedCents: 50_000 }), { ...buyer, totalCents: 20_000 })
    assert.equal(f.advanceCents, 20_000)
    assert.equal(f.codCents, 0)
    const pct = assessCod(rules({ advanceMode: 'percent', advancePercent: 250 }), buyer)
    assert.equal(pct.advanceCents, buyer.totalCents, 'percent is clamped to 100')
  })

  test('first order and high value require an advance: delivery charge when the mode asks none, else 10%', () => {
    const first = assessCod(rules({ requireAdvanceFirstOrder: true }), { ...buyer, firstOrder: true })
    assert.deepEqual(first.flags, ['first_order'])
    assert.equal(first.advanceCents, 12_000)
    const noShip = assessCod(rules({ requireAdvanceAboveCents: 100_000 }), { ...buyer, shippingCents: 0 })
    assert.deepEqual(noShip.flags, ['high_value'])
    assert.equal(noShip.advanceCents, 15_000)
    const repeat = assessCod(rules({ requireAdvanceFirstOrder: true }), buyer)
    assert.equal(repeat.decision, 'cod', 'a returning buyer is not asked')
    const both = assessCod(rules({ advanceMode: 'percent', advancePercent: 20, requireAdvanceFirstOrder: true }), {
      ...buyer,
      firstOrder: true,
    })
    assert.equal(both.advanceCents, 30_000, 'the shop’s own advance is kept when it is already set')
  })

  test('a blocked phone (in any form) or a total above the COD limit is blocked with a reason', () => {
    const b = assessCod(rules({ blockedPhones: ['+880 1712 345678'] }), buyer)
    assert.equal(b.decision, 'blocked')
    assert.deepEqual(b.flags, ['blocked_phone'])
    assert.match(b.reason!, /pay online/)
    const m = assessCod(rules({ maxCodCents: 100_000 }), buyer)
    assert.deepEqual(m.flags, ['max_cod_exceeded'])
    assert.equal(assessCod(rules({ maxCodCents: 150_000 }), buyer).decision, 'cod', 'the limit itself is allowed')
  })

  test('an unrecognised phone is flagged, not blocked', () => {
    const a = assessCod(rules(), { ...buyer, phone: '12345' })
    assert.deepEqual(a.flags, ['invalid_phone'])
    assert.equal(a.decision, 'cod')
  })
})

// --- on the database ---
before(async () => {
  await fx.prepareDatabase()
  await fx.startFakeApp()
})
beforeEach(async () => {
  await fx.cleanup()
  await db.delete(codPolicies).where(eq(codPolicies.shopId, SHOP))
  fx.resetFakeApp()
})
after(async () => {
  await fx.cleanup()
  await db.delete(codPolicies).where(eq(codPolicies.shopId, SHOP))
  await fx.stopFakeApp()
})

async function codMethod() {
  const [m] = await db
    .insert(paymentMethods)
    .values({ shopId: SHOP, provider: 'manual', name: 'Cash on delivery', gateway: 'manual', position: 9 })
    .returning()
  return m!
}
const placeCod = async (method: { id: string; provider: string; name: string }, patch: Parameters<typeof fx.order>[0] = {}) => {
  const o = await fx.order({ totalCents: 150_000, subtotalCents: 138_000, shippingCents: 12_000, currency: 'BDT', phone: '01712345678', paymentGateway: 'manual', ...patch })
  const risk = await db.transaction((tx) =>
    step.prepare(tx, {
      shopId: SHOP,
      order: { id: o.id, totalCents: o.totalCents, shippingCents: o.shippingCents, phone: o.phone, customerId: o.customerId },
      method: method as never,
    }),
  )
  return { o, risk }
}

describe('COD policy on an order', () => {
  test('without a saved policy nothing is recorded, and the default policy reads back unsaved', async () => {
    const m = await codMethod()
    const { o, risk } = await placeCod(m)
    assert.equal(risk, null)
    assert.equal(await cod.riskOf(SHOP, o.id, db), null)
    assert.equal((await cod.getPolicy(SHOP, db)).saved, false)
  })

  test('saving normalises the block list and refuses a method of another shop or a bad percent', async () => {
    const saved = await cod.setPolicy(SHOP, { blockedPhones: ['01812-000111', '+8801812000111', 'junk'] }, db)
    assert.deepEqual(saved.blockedPhones, ['8801812000111'])
    await assert.rejects(cod.setPolicy(SHOP, { advancePercent: 120 }, db))
    await assert.rejects(cod.setPolicy(SHOP, { advanceMethodId: crypto.randomUUID() }, db))
  })

  test('first order with an advance rule: recorded with flags, the advance through the payments app', async () => {
    const { method: bkash } = await fx.paymentsApp({ name: 'bKash' })
    const m = await codMethod()
    await cod.setPolicy(SHOP, { advanceMode: 'delivery_charge', requireAdvanceFirstOrder: true, maxCodCents: 500_000 }, db)
    const { o, risk } = await placeCod(m)
    assert.equal(risk!.decision, 'advance')
    assert.deepEqual(risk!.flags, ['first_order'])
    assert.equal(risk!.advanceCents, 12_000)
    assert.equal(risk!.codCents, 138_000)
    assert.equal(risk!.advanceMethodId, bkash.id)
    assert.equal(risk!.phone, '8801712345678')

    // the next order of the same buyer (typed differently) is not a first order
    const second = await placeCod(m, { phone: '+880 1712-345678' })
    assert.deepEqual(second.risk!.flags, [])
    assert.equal(second.risk!.advanceCents, 12_000, 'delivery charge mode still asks the shipping')
    assert.ok(o.id)
  })

  test('a blocked phone or an order above the COD limit refuses COD and the transaction rolls back', async () => {
    const m = await codMethod()
    await cod.setPolicy(SHOP, { blockedPhones: ['01712345678'] }, db)
    await assert.rejects(placeCod(m), refused('COD_NOT_ALLOWED'))
    await cod.setPolicy(SHOP, { blockedPhones: [], maxCodCents: 100_000 }, db)
    await assert.rejects(placeCod(m, { phone: '01999999999' }), refused('COD_NOT_ALLOWED'))
    assert.equal((await db.select().from(orderRiskAssessments).where(eq(orderRiskAssessments.shopId, SHOP))).length, 0)
  })

  test('no online method for the advance: the order stays COD, flagged advance_unavailable for staff', async () => {
    const m = await codMethod()
    await cod.setPolicy(SHOP, { advanceMode: 'percent', advancePercent: 10 }, db)
    const { risk } = await placeCod(m)
    assert.equal(risk!.decision, 'cod')
    assert.deepEqual(risk!.flags, ['advance_unavailable'])
    assert.equal(risk!.codCents, 150_000)
  })

  test('a payments-app order (not COD) is left alone by the COD rules', async () => {
    const { method } = await fx.paymentsApp({ name: 'bKash' })
    await cod.setPolicy(SHOP, { advanceMode: 'percent', advancePercent: 10, maxCodCents: 1 }, db)
    const { risk } = await placeCod(method)
    assert.equal(risk, null)
  })
})

describe('the payment step: advance online, the rest in cash', () => {
  test('begin starts a session for the advance only; resolving it leaves the order partly paid with no order.paid', async () => {
    const { app } = await fx.paymentsApp({ name: 'bKash' })
    const m = await codMethod()
    await cod.setPolicy(SHOP, { advanceMode: 'delivery_charge' }, db)
    const { o } = await placeCod(m)
    const started = await step.begin(SHOP, o.id, { returnUrl, paymentMethodId: m.id }, db)
    assert.equal(started.advanceCents, 12_000)
    assert.match(started.paymentUrl!, /^https:\/\/pay\.example\/checkout\//)
    assert.equal(received.length, 1)
    assert.deepEqual(received[0]!.body.amount, { cents: 12_000, currency: 'BDT' })

    const session = (await db.select().from(paymentSessions).where(eq(paymentSessions.orderId, o.id)))[0]!
    await sessions.resolve(SHOP, app.id, session.id, { externalId: 'TRX1', amount: { cents: 12_000, currency: 'BDT' } })
    const after = await orderRow(o.id)
    assert.equal(after.financialStatus, 'partially_paid')
    const sales = await db.select().from(orderTransactions).where(eq(orderTransactions.orderId, o.id))
    assert.equal(sales.length, 1)
    assert.equal(sales[0]!.amountCents, 12_000)
    assert.equal(sales[0]!.gateway, 'fakepay', 'booked under the gateway that took it')

    // back on the thank-you page: nothing more to pay online
    const again = await step.begin(SHOP, o.id, { returnUrl }, db)
    assert.deepEqual(again, { paymentUrl: null, paymentError: null, advanceCents: 0 })
  })

  test('plain COD and bank transfer have nothing to start; a payments-app order starts the full amount', async () => {
    const m = await codMethod()
    const { o } = await placeCod(m)
    assert.equal((await step.begin(SHOP, o.id, { returnUrl }, db)).paymentUrl, null)
    const { method } = await fx.paymentsApp({ name: 'bKash' })
    const full = await fx.order({ currency: 'BDT', paymentGateway: 'fakepay' })
    const started = await step.begin(SHOP, full.id, { returnUrl, paymentMethodId: method.id }, db)
    assert.ok(started.paymentUrl)
    assert.equal(started.advanceCents, 0)
    assert.deepEqual(received.at(-1)!.body.amount, { cents: 2500, currency: 'BDT' })
  })

  test('an app that is down gives a paymentError the buyer can retry from, not an exception', async () => {
    fx.behavior.pay = 'fail'
    const { method } = await fx.paymentsApp({ name: 'bKash' })
    const o = await fx.order({ paymentGateway: 'fakepay' })
    const started = await step.begin(SHOP, o.id, { returnUrl, paymentMethodId: method.id }, db)
    assert.equal(started.paymentUrl, null)
    assert.ok(started.paymentError)
  })
})

describe('amounts on resolve and a part amount on start', () => {
  test('an app reporting a different amount or currency is refused and nothing is paid', async () => {
    const { app, method } = await fx.paymentsApp()
    const o = await fx.order()
    const s = await sessions.startPayment(SHOP, o.id, { returnUrl, paymentMethodId: method.id })
    await assert.rejects(
      sessions.resolve(SHOP, app.id, s.id, { amount: { cents: 100, currency: 'USD' } }),
      refused('AMOUNT_MISMATCH'),
    )
    await assert.rejects(
      sessions.resolve(SHOP, app.id, s.id, { amount: { cents: 2500, currency: 'BDT' } }),
      refused('AMOUNT_MISMATCH'),
    )
    assert.equal((await fx.sessionOf(s.id))!.status, 'pending')
    assert.equal((await orderRow(o.id)).financialStatus, 'pending')
    await sessions.resolve(SHOP, app.id, s.id, { amount: { cents: 2500, currency: 'usd' } })
    assert.equal((await orderRow(o.id)).financialStatus, 'paid')
  })

  test('amountCents is capped at what is due and must be a positive whole number', async () => {
    const { method } = await fx.paymentsApp()
    const o = await fx.order()
    const s = await sessions.startPayment(SHOP, o.id, { returnUrl, paymentMethodId: method.id, amountCents: 999_999 })
    assert.equal(s.amountCents, 2500)
    const o2 = await fx.order()
    await assert.rejects(sessions.startPayment(SHOP, o2.id, { returnUrl, paymentMethodId: method.id, amountCents: 0 }))
    await assert.rejects(sessions.startPayment(SHOP, o2.id, { returnUrl, paymentMethodId: method.id, amountCents: 1.5 }))
  })
})

describe('reconciliation of pending sessions', () => {
  const withReconcile = (id: string, url: string | null) =>
    db.update(paymentMethods).set({ reconcileSessionUrl: url }).where(eq(paymentMethods.id, id))

  test('asks the app about pending sessions older than 10 minutes, signed, once per 10 minutes', async () => {
    const { method } = await fx.paymentsApp()
    await withReconcile(method.id, `${fx.appUrl}/reconcile`)
    const o = await fx.order()
    const s = await sessions.startPayment(SHOP, o.id, { returnUrl, paymentMethodId: method.id })
    received.length = 0

    assert.equal(await rawSessions.reconcileDue(20, db, new Date()), 0, 'too young')
    const later = new Date(Date.now() + 11 * 60_000)
    assert.equal(await rawSessions.reconcileDue(20, db, later), 1)
    assert.equal(received.length, 1)
    assert.equal(received[0]!.path, '/reconcile')
    assert.equal(received[0]!.body.kind, 'reconcile')
    assert.equal(received[0]!.body.id, s.id)
    assert.deepEqual(received[0]!.body.amount, { cents: 2500, currency: 'USD' })
    assert.ok(Object.keys(received[0]!.headers).some((h) => /signature/i.test(h)))

    assert.equal(await rawSessions.reconcileDue(20, db, new Date(later.getTime() + 60_000)), 0, 'not again within 10 min')
    assert.equal(await rawSessions.reconcileDue(20, db, new Date(later.getTime() + 11 * 60_000)), 1)
  })

  test('skips resolved sessions, methods without a reconcile URL, and apps that were uninstalled', async () => {
    const later = new Date(Date.now() + 11 * 60_000)
    const { app, method } = await fx.paymentsApp()
    await withReconcile(method.id, `${fx.appUrl}/reconcile`)
    const paid = await fx.order()
    const s = await sessions.startPayment(SHOP, paid.id, { returnUrl, paymentMethodId: method.id })
    await sessions.resolve(SHOP, app.id, s.id, {})

    const plain = await fx.paymentsApp()
    await sessions.startPayment(SHOP, (await fx.order()).id, { returnUrl, paymentMethodId: plain.method.id })

    const gone = await fx.paymentsApp()
    await withReconcile(gone.method.id, `${fx.appUrl}/reconcile`)
    await sessions.startPayment(SHOP, (await fx.order()).id, { returnUrl, paymentMethodId: gone.method.id })
    await db.update((await import('@shopnex/apps/schema')).appInstallations)
      .set({ uninstalledAt: new Date() })
      .where(eq((await import('@shopnex/apps/schema')).appInstallations.id, gone.installation.id))

    received.length = 0
    await rawSessions.reconcileDue(20, db, later)
    assert.equal(received.filter((r) => r.path === '/reconcile').length, 0)
  })

  test('an app reconfigured with a reconcile URL from another origin is refused', async () => {
    const { methodService } = { methodService: bindConn(await import('../src/methods'), db) }
    const { app } = await fx.paymentsApp()
    await assert.rejects(
      methodService.configure(SHOP, app.id, {
        paymentSessionUrl: `${fx.appUrl}/pay`,
        refundSessionUrl: `${fx.appUrl}/refund`,
        reconcileSessionUrl: 'https://evil.example/reconcile',
        ready: true,
      } as never),
    )
  })
})
