// bKash adapter end to end through the shared routes, against a mocked bKash API (no network, no real money).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { refOf } from '@shopnex/bd-payments'
import { harness, REFUND_ID, SESSION_ID } from '@shopnex/bd-payments/testing'
import { bkashGateway, verdictOf } from '../src/gateway'

const KEYS = { username: 'sandboxUser', password: 'pw', appKey: 'AK', appSecret: 'AS' }
const REF = refOf(SESSION_ID)

function setup() {
  const h = harness(bkashGateway)
  const g = h.gateway
  let grants = 0
  g.on('/auth/grant-token', (c) => {
    grants++
    assert.equal(c.headers.get('username'), 'sandboxUser')
    assert.deepEqual(JSON.parse(c.body), { app_key: 'AK', app_secret: 'AS' })
    return { statusCode: '0000', id_token: `tok${grants}`, refresh_token: 'rt', expires_in: 3600 }
  })
  g.on('/payment/create', (c) => {
    assert.equal(c.headers.get('authorization'), 'tok1')
    assert.equal(c.headers.get('x-app-key'), 'AK')
    const b = JSON.parse(c.body)
    assert.equal(b.amount, '1500.00')
    assert.equal(b.merchantInvoiceNumber, REF)
    assert.equal(b.intent, 'sale')
    return { paymentId: 'PAY1', bkashURL: 'https://sandbox.payment.bkash.com/?paymentId=PAY1', transactionStatus: 'Initiated' }
  })
  const completed = (amount = '1500.00') => ({
    paymentId: 'PAY1',
    trxId: 'TRX1',
    transactionStatus: 'Completed',
    amount,
    currency: 'BDT',
    merchantInvoiceNumber: REF,
  })
  return { h, g, completed, grants: () => grants }
}

async function started() {
  const s = setup()
  assert.equal((await s.h.connect(KEYS)).status, 200)
  const res = await s.h.session(150_000)
  assert.deepEqual(await res.json(), { redirectUrl: 'https://sandbox.payment.bkash.com/?paymentId=PAY1' })
  return s
}

describe('bKash', () => {
  it('pays only after a server-side execute; token is granted once and reused', async () => {
    const { h, g, completed, grants } = await started()
    g.on('/payment/execute', (c) => {
      assert.deepEqual(JSON.parse(c.body), { paymentId: 'PAY1' })
      return completed()
    })
    const back = await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=success&signature=abc`)
    assert.equal(back.status, 303)
    assert.deepEqual(h.calls.resolve, [[SESSION_ID, 'TRX1', { cents: 150_000, currency: 'BDT' }]])
    assert.equal(grants(), 1, 'settings test granted it; create and execute reused the cached token')
  })

  it('a second callback (execute already done) falls back to query and does not resolve twice', async () => {
    const { h, g, completed } = await started()
    g.on('/payment/execute', () => completed())
    const cb = `${h.urls('/x/cb/')}?paymentID=PAY1&status=success`
    await h.req(cb)
    g.on('/payment/execute', () => ({ internalCode: 'payment_already_completed', externalCode: '2062', errorMessageEn: 'Already completed' }))
    g.on('/query/payment', () => ({ ...completed(), verificationStatus: 'Complete' }))
    await h.req(cb)
    assert.equal(h.calls.resolve.length, 1)
  })

  it('execute error first time: query decides (paid)', async () => {
    const { h, g, completed } = await started()
    g.on('/payment/execute', () => ({ internalCode: 'payment_already_completed', externalCode: '2062' }))
    g.on('/query/payment', () => completed())
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=success`)
    assert.equal(h.calls.resolve.length, 1)
  })

  it('amount tampering: bKash reporting 1.00 for a 1500.00 order is not paid', async () => {
    const { h, g, completed } = await started()
    g.on('/payment/execute', () => completed('1.00'))
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=success`)
    assert.equal(h.calls.resolve.length, 0)
    assert.equal(h.calls.reject.length, 1)
  })

  it('a callback naming another paymentID does not execute anything', async () => {
    const { h, g } = await started()
    await h.req(`${h.urls('/x/cb/')}?paymentID=SOMEONE_ELSE&status=success`)
    assert.equal(g.to('/payment/execute').length + g.to('/query/payment').length, 0)
    assert.equal(h.calls.resolve.length + h.calls.reject.length, 0)
  })

  it('cancel: rejected once bKash confirms it never completed', async () => {
    const { h, g } = await started()
    g.on('/query/payment', () => ({ paymentId: 'PAY1', transactionStatus: 'Initiated', merchantInvoice: REF }))
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=cancel`)
    assert.equal(h.calls.reject.length, 1)
    assert.equal(g.to('/payment/execute').length, 0)
  })

  it('"cancel" redirect for a payment bKash says completed is still paid', async () => {
    const { h, g, completed } = await started()
    g.on('/query/payment', () => completed())
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=cancel`)
    assert.equal(h.calls.resolve.length, 1)
  })

  it('reconcile queries a pending payment', async () => {
    const { h, g, completed } = await started()
    g.on('/query/payment', () => ({ paymentId: 'PAY1', transactionStatus: 'Initiated' }))
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'pending' })
    g.on('/query/payment', () => completed())
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'paid' })
  })

  it('an expired token is renewed and the call retried once', async () => {
    const { h, g, completed } = await started()
    let n = 0
    g.on('/payment/execute', (c) => {
      n++
      if (c.headers.get('authorization') === 'tok1') return { statusCode: '2079', statusMessage: 'Invalid App Token' }
      return completed()
    })
    g.on('/auth/refresh-token', () => ({ statusCode: '0000', id_token: 'tok-fresh', refresh_token: 'rt2', expires_in: 3600 }))
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=success`)
    assert.equal(n, 2)
    assert.equal(h.calls.resolve.length, 1)
  })

  it('refund sends paymentId, trxId and the amount; done once', async () => {
    const { h, g, completed } = await started()
    g.on('/payment/execute', () => completed())
    await h.req(`${h.urls('/x/cb/')}?paymentID=PAY1&status=success`)
    g.on('/refund/payment/transaction', (c) => {
      const b = JSON.parse(c.body)
      assert.equal(b.paymentId, 'PAY1')
      assert.equal(b.trxId, 'TRX1')
      assert.equal(b.refundAmount, '500.00')
      return { originalTrxId: 'TRX1', refundTrxId: 'RTRX1', refundTransactionStatus: 'Completed', refundAmount: '500.00' }
    })
    await h.refund(50_000)
    await h.flush()
    await h.refund(50_000)
    await h.flush()
    assert.equal(g.to('/refund/payment/transaction').length, 1)
    assert.deepEqual(h.calls.resolve.at(-1), [REFUND_ID, 'RTRX1'])
  })

  it('wrong keys are refused at save; live needs its base URL', async () => {
    const h = harness(bkashGateway)
    h.gateway.on('/auth/grant-token', () => ({ statusCode: '2001', statusMessage: 'Invalid App Key' }))
    const bad = await h.connect(KEYS)
    assert.equal(bad.status, 400)
    assert.match(((await bad.json()) as { error: string }).error, /Invalid App Key/)
    const live = await harness(bkashGateway).connect(KEYS, 'live')
    assert.match(((await live.json()) as { error: string }).error, /live API base URL/)
  })

  it('verdicts: only Completed with trxId and our invoice is money', () => {
    const rec = { ref: REF } as never
    assert.equal(verdictOf({ transactionStatus: 'Completed', amount: '10.00' }, REF).status, 'pending')
    assert.equal(verdictOf({ transactionStatus: 'Completed', trxId: 'T', amount: '10', merchantInvoiceNumber: 'X' }, REF).status, 'failed')
    assert.equal(verdictOf({ transactionStatus: 'Failed' }, REF).status, 'failed')
    void rec
  })
})
