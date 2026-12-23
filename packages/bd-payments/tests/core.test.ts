// The shared core with a scripted adapter: keys tested before saving, signed callback URLs, idempotent settle,
// amount tampering refused, refunds once, reconciliation.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fromDecimal, refOf, sessionOf, signToken, toDecimal, readToken } from '../src/util'
import { harness, REFUND_ID, SESSION_ID } from '../src/testing'
import { GatewayError, type GatewayAdapter, type Verdict } from '../src/types'

function scripted() {
  const state = { verdict: { status: 'pending' } as Verdict, confirms: 0, refunds: 0, keyOk: true, down: false }
  const adapter: GatewayAdapter = {
    id: 'fakepay',
    name: 'FakePay',
    gateway: 'fakepay',
    description: 'test',
    currencies: ['BDT'],
    keysHelp: '',
    fields: [
      { name: 'storeId', label: 'Store ID' },
      { name: 'secret', label: 'Secret', secret: true },
      { name: 'note', label: 'Note', optional: true },
    ],
    async test(ctx) {
      if (!state.keyOk || ctx.creds.secret !== 's3cret') throw new GatewayError('bad keys')
      return 'ok'
    },
    async create(ctx, input) {
      const res = await ctx.fetch('https://gw.test/create', {
        method: 'POST',
        body: JSON.stringify({ ref: input.ref, cb: input.callbackUrl, ipn: input.ipnUrl, amount: toDecimal(input.amountCents) }),
      })
      const { url } = (await res.json()) as { url: string }
      return { redirectUrl: url, gatewayId: 'G1' }
    },
    async confirm() {
      state.confirms++
      if (state.down) throw new GatewayError('Gateway answered 503')
      return state.verdict
    },
    async refund(_ctx, record, input) {
      state.refunds++
      assert.equal(record.refundData?.trx, 'T1')
      return { status: 'done', externalId: `R-${input.amountCents}` }
    },
  }
  return { adapter, state }
}

async function paidSetup() {
  const { adapter, state } = scripted()
  const h = harness(adapter)
  h.gateway.on('/create', () => ({ url: 'https://gw.test/pay/1' }))
  assert.equal((await h.connect({ storeId: 'S1', secret: 's3cret' })).status, 200)
  assert.equal((await h.session(150_000)).status, 200)
  return { h, state }
}

describe('money and ids', () => {
  it('decimal strings round-trip and reject junk', () => {
    assert.equal(toDecimal(150_050), '1500.50')
    assert.equal(toDecimal(5), '0.05')
    assert.equal(fromDecimal('1500.5'), 150_050)
    assert.equal(fromDecimal('100.0000'), 10_000)
    assert.equal(fromDecimal(12.34), 1234)
    for (const bad of ['-1', '1e3', '12.34567', '', null, '1,000']) assert.equal(fromDecimal(bad), null)
    assert.throws(() => toDecimal(1.5))
  })
  it('session ref is 22 base62 chars and reversible', () => {
    const ref = refOf(SESSION_ID)
    assert.match(ref, /^[0-9A-Za-z]{22}$/)
    assert.equal(sessionOf(ref), SESSION_ID)
  })
  it('URL tokens: forged, altered or other-app tokens are refused', () => {
    const t = signToken('k1', 'bkash', { i: 'a', s: 'b', p: 'c' })
    assert.deepEqual(readToken('k1', 'bkash', t), { i: 'a', s: 'b', p: 'c' })
    assert.equal(readToken('k2', 'bkash', t), null)
    assert.equal(readToken('k1', 'nagad', t), null)
    const [body, mac] = t.split('.')
    const other = Buffer.from(JSON.stringify({ i: 'a', s: 'b', p: 'other' })).toString('base64url')
    assert.equal(readToken('k1', 'bkash', `${other}.${mac}`), null)
    assert.equal(readToken('k1', 'bkash', `${body}`), null)
  })
  it('URL tokens for UUID shops are compact (callback URL under SSLCommerz 255 chars) and tamper-proof', () => {
    const claims = { i: 'https://aisitebuilder.softochain.com', s: 'cb604940-490f-4711-b7d2-4cf6b9c6459b', p: SESSION_ID }
    const t = signToken('k1', 'sslcommerz', claims)
    assert.equal(t.split('.').length, 4)
    assert.ok(`https://gw-sslcommerz.aisitebuilder.softochain.com/x/ipn/${t}`.length <= 200)
    assert.deepEqual(readToken('k1', 'sslcommerz', t), claims)
    assert.equal(readToken('k2', 'sslcommerz', t), null)
    assert.equal(readToken('k1', 'bkash', t), null)
    const [s, , i, mac] = t.split('.')
    assert.equal(readToken('k1', 'sslcommerz', `${s}.${refOf(claims.s)}.${i}.${mac}`), null)
  })
})

describe('settings', () => {
  it('keys are tested before anything is stored; secrets are kept apart', async () => {
    const { adapter, state } = scripted()
    const h = harness(adapter)
    state.keyOk = false
    const bad = await h.connect({ storeId: 'S1', secret: 's3cret' })
    assert.equal(bad.status, 400)
    assert.equal(h.store.size + h.secrets.size, 0)
    state.keyOk = true
    const missing = await h.connect({ storeId: 'S1' })
    assert.equal(missing.status, 400)
    const ok = await h.connect({ storeId: 'S1', secret: 's3cret' }, 'live')
    assert.equal(ok.status, 200)
    const saved = h.store.get('gw:fakepay') as { mode: string; values: Record<string, string> }
    assert.equal(saved.mode, 'live')
    assert.deepEqual(saved.values, { storeId: 'S1' })
    assert.equal(JSON.stringify([...h.store.values()]).includes('s3cret'), false, 'secret not in plain data')
    assert.equal(h.secrets.get('gw:fakepay:secret'), 's3cret')
    // Re-saving without retyping the secret keeps it
    assert.equal((await h.connect({ storeId: 'S2' })).status, 200)
    assert.equal(h.calls.configure.length, 2)
    assert.match(JSON.stringify(h.calls.configure[0]), /reconcileSessionUrl/)
  })
})

describe('payment flow', () => {
  it('session: currency outside the gateway is refused; a retry reuses the page', async () => {
    const { h } = await paidSetup()
    assert.equal((await h.session(150_000, 'USD')).status, 502)
    const again = await h.session(150_000)
    assert.deepEqual(await again.json(), { redirectUrl: 'https://gw.test/pay/1' })
    assert.equal(h.gateway.to('/create').length, 1)
  })

  it('a callback is never trusted by itself: confirm decides, then the buyer goes back to the shop', async () => {
    const { h, state } = await paidSetup()
    state.verdict = { status: 'pending' }
    const back = await h.req(`${h.urls('/x/cb/')}?status=success`)
    assert.equal(back.status, 303)
    assert.equal(back.headers.get('location'), 'https://shop.test/orders/ord_1')
    assert.equal(h.calls.resolve.length, 0)
  })

  it('duplicate IPNs / callbacks resolve exactly once', async () => {
    const { h, state } = await paidSetup()
    state.verdict = { status: 'paid', amountCents: 150_000, currency: 'BDT', externalId: 'TRX9', refundData: { trx: 'T1' } }
    const ipn = h.urls('/x/ipn/')
    const outcomes = await Promise.all([h.form(ipn, {}), h.form(ipn, {}), h.req(h.urls('/x/cb/'))])
    assert.equal(outcomes.filter((r) => r.status === 200 || r.status === 303).length, 3)
    await h.form(ipn, {})
    await h.reconcile()
    assert.equal(h.calls.resolve.length, 1)
    assert.deepEqual(h.calls.resolve[0], [SESSION_ID, 'TRX9', { cents: 150_000, currency: 'BDT' }])
    assert.equal(state.confirms, 1, 'the gateway is asked once; later notices see the paid record')
  })

  it('a forged or altered IPN URL is refused without touching the gateway', async () => {
    const { h, state } = await paidSetup()
    const ipn = h.urls('/x/ipn/')
    const forged = signToken('wrong-key', 'fakepay', { i: 'https://shop.test', s: 'shop_1', p: SESSION_ID })
    assert.equal((await h.form(`/x/ipn/${forged}`, {})).status, 400)
    assert.equal((await h.form(`${ipn}x`, {})).status, 400)
    assert.equal((await h.req(`/x/cb/${forged}`)).status, 400)
    assert.equal(state.confirms, 0)
  })

  it('amount tampering: a paid verdict for another amount or currency is never resolved', async () => {
    for (const verdict of [
      { status: 'paid', amountCents: 100, currency: 'BDT', externalId: 'X' },
      { status: 'paid', amountCents: 150_000, currency: 'USD', externalId: 'X' },
    ] as Verdict[]) {
      const { h, state } = await paidSetup()
      state.verdict = verdict
      const res = await h.form(h.urls('/x/ipn/'), { amount: '1500.00' })
      assert.deepEqual(await res.json(), { ok: true, outcome: 'mismatch' })
      assert.equal(h.calls.resolve.length, 0)
      assert.equal(h.calls.reject.length, 1)
      assert.ok(h.logged.some((m) => m.startsWith('AMOUNT MISMATCH')))
      // Final: a later "paid" notice does not flip it
      state.verdict = { status: 'paid', amountCents: 150_000, currency: 'BDT', externalId: 'X' }
      await h.form(h.urls('/x/ipn/'), {})
      assert.equal(h.calls.resolve.length, 0)
    }
  })

  it('failed verdict rejects once; a gateway error leaves it pending', async () => {
    const { h, state } = await paidSetup()
    state.verdict = { status: 'failed', reason: 'cancelled' }
    await h.form(h.urls('/x/ipn/'), {})
    await h.form(h.urls('/x/ipn/'), {})
    assert.equal(h.calls.reject.length, 1)
    const { h: h2, state: s2 } = await paidSetup()
    s2.down = true
    const res = await h2.reconcile()
    assert.equal(res.status, 202)
    assert.equal(h2.calls.reject.length + h2.calls.resolve.length, 0)
  })

  it('paid but ShopNex down: saved first, the resolve is retried by the next notice', async () => {
    const { h, state } = await paidSetup()
    state.verdict = { status: 'paid', amountCents: 150_000, currency: 'BDT', externalId: 'TRX9' }
    h.faults.resolve = 1
    await h.form(h.urls('/x/ipn/'), {})
    assert.equal(h.calls.resolve.length, 0)
    assert.equal((h.store.get(`pay:${SESSION_ID}`) as { status: string }).status, 'paid')
    await h.reconcile()
    assert.equal(h.calls.resolve.length, 1)
    assert.equal(state.confirms, 1)
  })

  it('reconcile asks the gateway for a session still pending', async () => {
    const { h, state } = await paidSetup()
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'pending' })
    state.verdict = { status: 'paid', amountCents: 150_000, currency: 'BDT', externalId: 'TRX9' }
    assert.deepEqual(await (await h.reconcile()).json(), { outcome: 'paid' })
    assert.deepEqual(await (await h.reconcile('11111111-2222-4333-8444-555555555555')).json(), { outcome: 'unknown' })
    assert.equal(h.calls.resolve.length, 1)
  })
})

describe('refunds', () => {
  async function paid() {
    const s = await paidSetup()
    s.state.verdict = { status: 'paid', amountCents: 150_000, currency: 'BDT', externalId: 'TRX9', refundData: { trx: 'T1' } }
    await s.h.reconcile()
    s.h.calls.resolve.length = 0
    return s
  }

  it('refunds once, and a repeated refund request does not refund again', async () => {
    const { h, state } = await paid()
    assert.equal((await h.refund(50_000)).status, 202)
    await h.flush()
    assert.deepEqual(h.calls.resolve, [[REFUND_ID, 'R-50000']])
    await h.refund(50_000)
    await h.flush()
    assert.equal(state.refunds, 1)
    assert.equal(h.calls.resolve.length, 2, 'the repeat only re-reports the done refund')
  })

  it('more than paid, another currency or an unpaid session is rejected without calling the gateway', async () => {
    for (const [cents, cur] of [
      [150_001, 'BDT'],
      [100, 'USD'],
    ] as const) {
      const { h, state } = await paid()
      await h.refund(cents, cur)
      await h.flush()
      assert.equal(state.refunds, 0)
      assert.equal(h.calls.reject.length, 1)
    }
    const { h, state } = await paidSetup()
    await h.refund(100)
    await h.flush()
    assert.equal(state.refunds, 0)
    assert.match(String(h.calls.reject[0]![1]), /No paid FakePay payment/)
  })

  it('a gateway without a refund API rejects with the merchant-panel note', async () => {
    const { adapter } = scripted()
    delete adapter.refund
    adapter.refundUnsupported = 'Use the panel'
    const h = harness(adapter)
    await h.refund(100)
    await h.flush()
    assert.deepEqual(h.calls.reject, [[REFUND_ID, 'Use the panel']])
  })
})
