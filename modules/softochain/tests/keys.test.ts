// L2: per-purpose keys derived from the shared secret, current + next secret for rotation, legacy raw-secret signatures
// only while SOFTOCHAIN_LEGACY_SIGNATURES is not `off`.
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { softochainRoutes } = await import('../src/routes')
const { sign } = await import('../src/signing')
const { deriveKey, verificationKeys } = await import('../src/keys')
const { makeSsoToken, verifySsoToken, SsoError } = await import('../src/sso')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)
afterEach(() => {
  process.env.SOFTOCHAIN_SHARED_SECRET = fx.SECRET
  delete process.env.SOFTOCHAIN_SHARED_SECRET_NEXT
  delete process.env.SOFTOCHAIN_LEGACY_SIGNATURES
})

type Signed = { key: string | Buffer; version?: string | null }
async function health(o: Signed) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonce = randomBytes(16).toString('hex')
  const signature = sign(o.key, { timestamp, nonce, method: 'GET', path: '/softochain/health', body: '' })
  const headers: Record<string, string> = { 'x-sc-timestamp': timestamp, 'x-sc-nonce': nonce, 'x-sc-signature': signature }
  if (o.version !== null) headers['x-sc-key-version'] = o.version ?? '2'
  const res = await softochainRoutes.request('/softochain/health', { headers })
  return { status: res.status, body: (await res.json()) as { error?: { code: string } } }
}

describe('L2 derived keys', () => {
  test('match the vector the PHP module checks (ShopnexClientTest), one key per purpose', () => {
    const secret = 'test-shared-secret-0123456789abcdef'
    assert.equal(deriveKey(secret, 'api').toString('hex'), 'b883fc0afcb5f2cdfad6583d5ffc49999af16c9c771fa9cb356117f00180e2f8')
    assert.equal(deriveKey(secret, 'sso').toString('hex'), 'd86b1250c408c8817fb7c5ae3d0c4dc2ddeb03cc8dc3966baeafb2cf4f24c369')
  })
  test('the documented v2 request vector (provisioning-api.md §1)', () => {
    const vector = { timestamp: '1760000000', nonce: '00112233445566778899aabbccddeeff', method: 'POST', path: '/api/softochain/shops', body: '{"a":1}' }
    assert.equal(sign(deriveKey('test-secret', 'api'), vector), '3255389adabc9bebff9ba4ac4bcc8d1f39d70836dbb16d3f37cadf8e53acfa72')
  })
})

describe('L2 API signatures', () => {
  test('version 2 with the derived API key is accepted', async () => {
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api') })).status, 200)
  })
  test('version 2 signed with the raw secret or the SSO key is refused', async () => {
    assert.equal((await health({ key: fx.SECRET! })).status, 401)
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'sso') })).body.error?.code, 'bad_signature')
  })
  test('an unknown key version is refused', async () => {
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api'), version: '3' })).status, 401)
  })
  test('an older module (no version, raw secret) is accepted only while legacy signatures are on', async () => {
    assert.equal((await health({ key: fx.SECRET!, version: null })).status, 200)
    // ...and without a version header a derived key is not tried, so nothing is ambiguous
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api'), version: null })).status, 401)
    process.env.SOFTOCHAIN_LEGACY_SIGNATURES = 'off'
    assert.equal((await health({ key: fx.SECRET!, version: null })).status, 401)
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api') })).status, 200)
  })
  test('rotation: the current and the next secret are both accepted, nothing else', async () => {
    const next = 'next-shared-secret-abcdefghijklmnop'
    assert.equal((await health({ key: deriveKey(next, 'api') })).status, 401)
    process.env.SOFTOCHAIN_SHARED_SECRET_NEXT = next
    assert.equal((await health({ key: deriveKey(next, 'api') })).status, 200)
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api') })).status, 200)
    // Rotation finished: the new secret is current, the old one is gone
    process.env.SOFTOCHAIN_SHARED_SECRET = next
    delete process.env.SOFTOCHAIN_SHARED_SECRET_NEXT
    assert.equal((await health({ key: deriveKey(fx.SECRET!, 'api') })).status, 401)
    assert.equal((await health({ key: deriveKey(next, 'api') })).status, 200)
  })
  test('no secret at all is 503, also when only legacy is on', async () => {
    delete process.env.SOFTOCHAIN_SHARED_SECRET
    assert.equal((await health({ key: 'whatever' })).status, 503)
  })
})

describe('L2 SSO tokens', () => {
  const payload = () => {
    const iat = Math.floor(Date.now() / 1000)
    return { shop_id: 'shp_x', ref: 'fb_client_1', email: 'a@sc-test.example', iat, exp: iat + 60, jti: randomBytes(16).toString('hex') }
  }
  test('a token signed with the derived SSO key verifies against the configured keys', () => {
    assert.equal(verifySsoToken(verificationKeys('sso'), makeSsoToken(fx.SECRET!, payload())).shop_id, 'shp_x')
  })
  test('a token signed with the API key is refused (no cross-purpose use)', () => {
    const p = payload()
    const body = Buffer.from(JSON.stringify(p)).toString('base64url')
    const forged = `${body}.${createHmac('sha256', deriveKey(fx.SECRET!, 'api')).update(body).digest('base64url')}`
    assert.throws(() => verifySsoToken(verificationKeys('sso'), forged), (e: unknown) => e instanceof SsoError && e.reason === 'bad_signature')
  })
  test('a legacy token (raw secret) verifies only while legacy signatures are on', () => {
    const token = makeSsoToken(fx.SECRET!, payload(), { legacy: true })
    assert.equal(verifySsoToken(verificationKeys('sso'), token).shop_id, 'shp_x')
    process.env.SOFTOCHAIN_LEGACY_SIGNATURES = 'off'
    assert.throws(() => verifySsoToken(verificationKeys('sso'), token), SsoError)
  })
  test('rotation: a token from the next secret verifies once it is configured', () => {
    const next = 'next-shared-secret-abcdefghijklmnop'
    const token = makeSsoToken(next, payload())
    assert.throws(() => verifySsoToken(verificationKeys('sso'), token), SsoError)
    process.env.SOFTOCHAIN_SHARED_SECRET_NEXT = next
    assert.equal(verifySsoToken(verificationKeys('sso'), token).shop_id, 'shp_x')
  })
})
