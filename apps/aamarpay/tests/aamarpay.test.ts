// aamarPay adapter end to end through the shared routes, against a mocked aamarPay API (no network, no money).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { refOf } from '@shopnex/bd-payments'
import { harness, REFUND_ID, SESSION_ID } from '@shopnex/bd-payments/testing'
import { aamarpayGateway } from '../src/gateway'

const KEYS = { storeId: 'aamarpaytest', signatureKey: 'sandbox-key' }
const REF = refOf(SESSION_ID)
const success = (over: Record<string, string> = {}) => ({
  pg_txnid: 'AAM1',
  mer_txnid: REF,
  amount: '1500.00',
  pay_status: 'Successful',
  status_code: '2',
  currency: 'BDT',
  currency_merchant: 'BDT',
  ...over,
})

async function started() {
  const h = harness(aamarpayGateway)
  const g = h.gateway
  g.on('/api/v1/trxcheck/request.php', (c) => {
    assert.equal(c.url.searchParams.get('signature_key'), 'sandbox-key')
    return { error: 'No transaction found' }
  })
  g.on('/jsonpost.php', (c) => {
    assert.equal(c.url.origin, 'https://sandbox.aamarpay.com')
    const b = JSON.parse(c.body)
    assert.equal(b.amount, '1500.00')
    assert.equal(b.tran_id, REF)
    assert.equal(b.type, 'json')
    return { result: 'true', payment_url: 'https://sandbox.aamarpay.com/paynow.php?track=1' }
  })
  assert.equal((await h.connect(KEYS)).status, 200)
  assert.deepEqual(await (await h.session(150_000)).json(), { redirectUrl: 'https://sandbox.aamarpay.com/paynow.php?track=1' })
  return { h, g }
}

describe('aamarPay', () => {
  it('a "Successful" POST back is checked with Search Transaction before it counts', async () => {
    const { h, g } = await started()
    g.on('/api/v1/trxcheck/request.php', (c) => {
      assert.equal(c.url.searchParams.get('request_id'), REF)
      return success()
    })
    const back = await h.form(h.urls('/x/cb/'), { pay_status: 'Successful', mer_txnid: REF, amount: '1500.00' })
    assert.equal(back.status, 303)
    assert.deepEqual(h.calls.resolve, [[SESSION_ID, 'AAM1', { cents: 150_000, currency: 'BDT' }]])
  })

  it('a forged "Successful" POST back is not paid when aamarPay has no such payment', async () => {
    const { h } = await started()
    await h.form(h.urls('/x/cb/'), { pay_status: 'Successful', status_code: '2', mer_txnid: REF, amount: '1500.00' })
    assert.equal(h.calls.resolve.length, 0)
  })

  it('amount tampering: aamarPay reporting 15.00 is not paid', async () => {
    const { h, g } = await started()
    g.on('/api/v1/trxcheck/request.php', () => success({ amount: '15.00' }))
    await h.form(h.urls('/x/cb/'), {})
    assert.equal(h.calls.resolve.length, 0)
    assert.equal(h.calls.reject.length, 1)
  })

  it("another order's transaction is refused", async () => {
    const { h, g } = await started()
    g.on('/api/v1/trxcheck/request.php', () => success({ mer_txnid: 'OTHER' }))
    await h.form(h.urls('/x/cb/'), {})
    assert.equal(h.calls.resolve.length, 0)
  })

  it('duplicate POST backs resolve once; failed is rejected', async () => {
    const { h, g } = await started()
    g.on('/api/v1/trxcheck/request.php', () => success())
    await Promise.all([h.form(h.urls('/x/cb/'), {}), h.form(h.urls('/x/cb/'), {}), h.reconcile()])
    assert.equal(h.calls.resolve.length, 1)
    const f = await started()
    f.g.on('/api/v1/trxcheck/request.php', () => success({ pay_status: 'Failed', status_code: '7' }))
    await f.h.form(f.h.urls('/x/cb/'), {})
    assert.equal(f.h.calls.reject.length, 1)
  })

  it('no refund API: the refund session is rejected with the merchant-panel note', async () => {
    const { h, g } = await started()
    g.on('/api/v1/trxcheck/request.php', () => success())
    await h.reconcile()
    await h.refund(10_000)
    await h.flush()
    assert.equal(h.calls.reject.length, 1)
    assert.equal(h.calls.reject[0]![0], REFUND_ID)
    assert.match(String(h.calls.reject[0]![1]), /merchant panel/)
  })

  it('a bad signature key is refused at save', async () => {
    const h = harness(aamarpayGateway)
    h.gateway.on('/api/v1/trxcheck/request.php', () => ({ error: 'Invalid Store ID or Signature Key' }))
    assert.equal((await h.connect(KEYS)).status, 400)
  })
})
