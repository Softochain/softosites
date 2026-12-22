// SSLCommerz adapter end to end through the shared routes, against a mocked SSLCommerz API (no network, no money).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { refOf } from '@shopnex/bd-payments'
import { harness, REFUND_ID, SESSION_ID } from '@shopnex/bd-payments/testing'
import { sslcommerzGateway, verifySign } from '../src/gateway'

const KEYS = { storeId: 'testbox', storePassword: 'qwerty' }
const REF = refOf(SESSION_ID)
const md5 = (s: string) => createHash('md5').update(s).digest('hex')

/** Signs IPN fields the way SSLCommerz does (verify_key lists the fields; store_passwd is md5'd) */
function signed(fields: Record<string, string>, password = 'qwerty') {
  const keys = Object.keys(fields)
  const all: Record<string, string> = { ...fields, store_passwd: md5(password) }
  const joined = Object.keys(all)
    .sort()
    .map((k) => `${k}=${all[k]}`)
    .join('&')
  return { ...fields, verify_key: keys.join(','), verify_sign: md5(`${joined}&`) }
}

const ipnFields = (over: Record<string, string> = {}) =>
  signed({ tran_id: REF, val_id: 'VAL1', amount: '1500.00', currency: 'BDT', status: 'VALID', ...over })

const validation = (over: Record<string, string> = {}) => ({
  status: 'VALID',
  tran_id: REF,
  val_id: 'VAL1',
  amount: '1500.00',
  currency: 'BDT',
  currency_type: 'BDT',
  currency_amount: '1500.00',
  bank_tran_id: 'BANK1',
  risk_level: '0',
  APIConnect: 'DONE',
  ...over,
})

async function started() {
  const h = harness(sslcommerzGateway)
  const g = h.gateway
  g.on('/merchantTransIDvalidationAPI.php', (c) => {
    assert.equal(c.url.searchParams.get('store_id'), 'testbox')
    return { APIConnect: 'DONE', no_of_trans_found: 0, element: [] }
  })
  g.on('/gwprocess/v4/api.php', (c) => {
    assert.equal(c.url.origin, 'https://sandbox.sslcommerz.com')
    const b = new URLSearchParams(c.body)
    assert.equal(b.get('total_amount'), '1500.00')
    assert.equal(b.get('tran_id'), REF)
    assert.match(b.get('ipn_url')!, /\/x\/ipn\//)
    assert.match(b.get('success_url')!, /\/x\/cb\//)
    return { status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/abc', sessionkey: 'SK1' }
  })
  assert.equal((await h.connect(KEYS)).status, 200)
  assert.deepEqual(await (await h.session(150_000)).json(), { redirectUrl: 'https://sandbox.sslcommerz.com/EasyCheckOut/abc' })
  return { h, g }
}

describe('SSLCommerz', () => {
  it('verify_sign: correct passes; wrong password, edited field or missing sign fails', () => {
    const f = ipnFields()
    assert.equal(verifySign(f, 'qwerty'), true)
    assert.equal(verifySign(f, 'other'), false)
    assert.equal(verifySign({ ...f, amount: '1.00' }, 'qwerty'), false)
    assert.equal(verifySign({ ...f, verify_sign: '' }, 'qwerty'), false)
  })

  it('IPN with a valid signature is paid only after the validation API agrees', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', (c) => {
      assert.equal(c.url.searchParams.get('val_id'), 'VAL1')
      return validation()
    })
    const res = await h.form(h.urls('/x/ipn/'), ipnFields())
    assert.deepEqual(await res.json(), { ok: true, outcome: 'paid' })
    assert.deepEqual(h.calls.resolve, [[SESSION_ID, 'BANK1', { cents: 150_000, currency: 'BDT' }]])
  })

  it('duplicate IPN + success redirect: one resolve, one validation call', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => validation())
    await Promise.all([h.form(h.urls('/x/ipn/'), ipnFields()), h.form(h.urls('/x/ipn/'), ipnFields())])
    await h.form(h.urls('/x/cb/'), ipnFields())
    assert.equal(h.calls.resolve.length, 1)
    assert.equal(g.to('/validationserverAPI.php').length, 1)
  })

  it('a forged IPN (bad signature) is not used: the query by tran_id decides, and finds nothing', async () => {
    const { h, g } = await started()
    const forged = { ...ipnFields(), verify_sign: md5('x') }
    const res = await h.form(h.urls('/x/ipn/'), forged)
    assert.deepEqual(await res.json(), { ok: true, outcome: 'pending' })
    assert.equal(g.to('/validationserverAPI.php').length, 0)
    assert.equal(h.calls.resolve.length, 0)
  })

  it('amount tampering: validation reporting 10.00 for a 1500.00 order is not paid', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => validation({ amount: '10.00', currency_amount: '10.00' }))
    const res = await h.form(h.urls('/x/ipn/'), ipnFields({ amount: '10.00' }))
    assert.deepEqual(await res.json(), { ok: true, outcome: 'mismatch' })
    assert.equal(h.calls.resolve.length, 0)
  })

  it("a val_id from another order's payment is refused", async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => validation({ tran_id: 'SOMEONEELSE' }))
    // Signed fields naming our tran_id, but the val_id belongs to another transaction
    const res = await h.form(h.urls('/x/ipn/'), ipnFields())
    assert.deepEqual(await res.json(), { ok: true, outcome: 'failed' })
    assert.equal(h.calls.resolve.length, 0)
  })

  it('INVALID_TRANSACTION fails the session', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => ({ status: 'INVALID_TRANSACTION', APIConnect: 'DONE' }))
    await h.form(h.urls('/x/ipn/'), ipnFields())
    assert.equal(h.calls.reject.length, 1)
  })

  it('reconcile: query by tran_id → validate the VALID element', async () => {
    const { h, g } = await started()
    g.on('/merchantTransIDvalidationAPI.php', () => ({ APIConnect: 'DONE', no_of_trans_found: 1, element: [{ status: 'PENDING', tran_id: REF }] }))
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'pending' })
    g.on('/merchantTransIDvalidationAPI.php', () => ({
      APIConnect: 'DONE',
      no_of_trans_found: 2,
      element: [
        { status: 'FAILED', tran_id: REF, val_id: 'V0' },
        { status: 'VALID', tran_id: REF, val_id: 'VAL1' },
      ],
    }))
    g.on('/validationserverAPI.php', () => validation())
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'paid' })
  })

  it('buyer cancels: rejected only when SSLCommerz has nothing for the transaction', async () => {
    const { h } = await started()
    await h.form(h.urls('/x/cb/'), { tran_id: REF, status: 'CANCELLED' })
    assert.equal(h.calls.reject.length, 1)
  })

  it('refund uses bank_tran_id, a refund_trans_id and the amount', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => validation())
    await h.form(h.urls('/x/ipn/'), ipnFields())
    g.on('/merchantTransIDvalidationAPI.php', (c) => {
      const q = c.url.searchParams
      assert.equal(q.get('bank_tran_id'), 'BANK1')
      assert.equal(q.get('refund_amount'), '200.00')
      assert.equal(q.get('refund_trans_id'), REFUND_ID.replace(/-/g, '').slice(0, 30))
      return { APIConnect: 'DONE', bank_tran_id: 'BANK1', status: 'success', refund_ref_id: 'RR1' }
    })
    await h.refund(20_000)
    await h.flush()
    assert.deepEqual(h.calls.resolve.at(-1), [REFUND_ID, 'RR1'])
  })

  it('refund refused by SSLCommerz (e.g. IP not whitelisted) rejects with its reason', async () => {
    const { h, g } = await started()
    g.on('/validationserverAPI.php', () => validation())
    await h.form(h.urls('/x/ipn/'), ipnFields())
    g.on('/merchantTransIDvalidationAPI.php', () => ({ APIConnect: 'INVALID_REQUEST', status: 'failed', errorReason: 'IP not allowed' }))
    await h.refund(20_000)
    await h.flush()
    assert.match(String(h.calls.reject.at(-1)![1]), /INVALID_REQUEST/)
  })

  it('wrong store keys are refused at save', async () => {
    const h = harness(sslcommerzGateway)
    h.gateway.on('/merchantTransIDvalidationAPI.php', () => ({ APIConnect: 'INVALID_REQUEST' }))
    assert.equal((await h.connect(KEYS)).status, 400)
    assert.equal(h.store.size, 0)
  })
})
