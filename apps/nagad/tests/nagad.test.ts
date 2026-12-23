// Nagad adapter (unverified API shape) end to end through the shared routes, against a mock Nagad that really
// decrypts and checks our RSA signatures and answers with its own (fresh test key pairs; no network, no money).
import assert from 'node:assert/strict'
import { constants, createSign, createVerify, generateKeyPairSync, privateDecrypt, publicEncrypt } from 'node:crypto'
import { describe, it } from 'node:test'
import { refOf } from '@shopnex/bd-payments'
import { harness, SESSION_ID } from '@shopnex/bd-payments/testing'
import { nagadGateway, nagadTime, orderIdOf, pem } from '../src/gateway'

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
const nagad = generateKeyPairSync('rsa', { modulusLength: 2048 })
// Handed over the way Nagad merchants usually get them: bare base64 without PEM armour
const bare = (k: string) => k.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')
const KEYS = {
  merchantId: '683002007104225',
  merchantPrivateKey: bare(merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string),
  nagadPublicKey: bare(nagad.publicKey.export({ type: 'spki', format: 'pem' }) as string),
}
const REF = refOf(SESSION_ID)

const decrypt = (b64: string) =>
  JSON.parse(privateDecrypt({ key: nagad.privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(b64, 'base64')).toString())
const merchantSigned = (data: unknown, sig: string) =>
  createVerify('RSA-SHA256').update(JSON.stringify(data)).verify(merchant.publicKey, sig, 'base64')
const toMerchant = (data: unknown) =>
  publicEncrypt({ key: merchant.publicKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.stringify(data))).toString('base64')
const nagadSign = (data: unknown) => createSign('RSA-SHA256').update(JSON.stringify(data)).sign(nagad.privateKey, 'base64')

function mockNagad(h: ReturnType<typeof harness>) {
  const challenges = new Map<string, string>()
  h.gateway.on(/\/check-out\/initialize\//, (c) => {
    assert.equal(c.headers.get('X-KM-Api-Version'), 'v-0.2.0')
    const body = JSON.parse(c.body)
    const data = decrypt(body.sensitiveData)
    assert.ok(merchantSigned(data, body.signature), 'initialize signed with the merchant key')
    assert.equal(data.merchantId, KEYS.merchantId)
    assert.ok(c.url.pathname.endsWith(`/${KEYS.merchantId}/${data.orderId}`))
    const reply = { paymentReferenceId: `PRI-${data.orderId}`, challenge: 'nagad-challenge', acceptDateTime: data.datetime }
    challenges.set(reply.paymentReferenceId, reply.challenge)
    return { sensitiveData: toMerchant(reply), signature: nagadSign(reply) }
  })
  h.gateway.on(/\/check-out\/complete\//, (c) => {
    const body = JSON.parse(c.body)
    const data = decrypt(body.sensitiveData)
    assert.ok(merchantSigned(data, body.signature))
    const pri = decodeURIComponent(c.url.pathname.split('/').pop()!)
    assert.equal(data.challenge, challenges.get(pri))
    assert.equal(data.currencyCode, '050')
    assert.equal(data.amount, '1500.00')
    assert.match(body.merchantCallbackURL, /\/x\/cb\//)
    return { status: 'Success', callBackUrl: `https://sandbox.mynagad.com/pay/${pri}` }
  })
}

const verified = (over: Record<string, string> = {}) => ({
  merchantId: KEYS.merchantId,
  orderId: orderIdOf(REF),
  paymentRefId: `PRI-${orderIdOf(REF)}`,
  amount: '1500.00',
  issuerPaymentRefNo: 'NGD123',
  status: 'Success',
  statusCode: '000',
  ...over,
})

async function started() {
  const h = harness(nagadGateway)
  mockNagad(h)
  const saved = await h.connect(KEYS)
  assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()))
  const res = await h.session(150_000)
  assert.deepEqual(await res.json(), { redirectUrl: `https://sandbox.mynagad.com/pay/PRI-${orderIdOf(REF)}` })
  return h
}

describe('Nagad (unverified API)', () => {
  it('helpers: Bangladesh time, 20-char order id, PEM wrapping', () => {
    assert.equal(nagadTime(Date.UTC(2026, 11, 23, 20, 5, 9)), '20261224020509')
    assert.equal(orderIdOf(REF).length, 20)
    assert.match(pem('QUJD', 'PUBLIC KEY'), /^-----BEGIN PUBLIC KEY-----\nQUJD\n-----END PUBLIC KEY-----$/)
  })

  it('initialize + complete with encrypted, signed payloads; paid only after verify/payment', async () => {
    const h = await started()
    h.gateway.on(/\/verify\/payment\//, (c) => {
      assert.ok(c.url.pathname.endsWith(`/verify/payment/PRI-${orderIdOf(REF)}`))
      return verified()
    })
    const back = await h.req(`${h.urls('/x/cb/')}?payment_ref_id=PRI-${orderIdOf(REF)}&status=Success&order_id=${orderIdOf(REF)}`)
    assert.equal(back.status, 303)
    assert.deepEqual(h.calls.resolve, [[SESSION_ID, 'NGD123', { cents: 150_000, currency: 'BDT' }]])
  })

  it('a callback with another payment_ref_id is ignored', async () => {
    const h = await started()
    await h.req(`${h.urls('/x/cb/')}?payment_ref_id=OTHER&status=Success`)
    assert.equal(h.gateway.calls.filter((c) => c.url.pathname.includes('/verify/')).length, 0)
  })

  it('amount tampering and another order are refused; aborted is rejected', async () => {
    const a = await started()
    a.gateway.on(/\/verify\/payment\//, () => verified({ amount: '1.00' }))
    await a.req(a.urls('/x/cb/'))
    assert.equal(a.calls.resolve.length, 0)
    const b = await started()
    b.gateway.on(/\/verify\/payment\//, () => verified({ orderId: 'OTHERORDER0000000000' }))
    await b.req(b.urls('/x/cb/'))
    assert.equal(b.calls.resolve.length, 0)
    const c = await started()
    c.gateway.on(/\/verify\/payment\//, () => verified({ status: 'Aborted' }))
    await c.req(`${c.urls('/x/cb/')}?status=Aborted`)
    assert.equal(c.calls.reject.length, 1)
  })

  it('a reply not signed by Nagad is refused at save', async () => {
    const h = harness(nagadGateway)
    const impostor = generateKeyPairSync('rsa', { modulusLength: 2048 })
    h.gateway.on(/\/check-out\/initialize\//, () => {
      const reply = { paymentReferenceId: 'X', challenge: 'c' }
      return {
        sensitiveData: toMerchant(reply),
        signature: createSign('RSA-SHA256').update(JSON.stringify(reply)).sign(impostor.privateKey, 'base64'),
      }
    })
    const res = await h.connect(KEYS)
    assert.equal(res.status, 400)
    assert.match(((await res.json()) as { error: string }).error, /signature/)
  })

  it('garbage keys are refused before calling Nagad', async () => {
    const h = harness(nagadGateway)
    const res = await h.connect({ ...KEYS, merchantPrivateKey: 'not-a-key' })
    assert.equal(res.status, 400)
    assert.equal(h.gateway.calls.length, 0)
  })
})
