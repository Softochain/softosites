// Security: x-softo-client-ip / -ua on POST /api/marketing/events are believed only when the storefront signed them.
// Anyone else gets the address our proxy saw, so nobody can pick the IP sent to Meta/TikTok or dodge the rate limit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientRelayKey, eventClient, proxiedIp, signClient } from '../src/client'
import { buyerIp, relayHeaders } from '../../../templates/storefront/src/core/client-relay'

const env = { SHOPNEX_SECRET: 'test-secret-test-secret-test-secret-0123' }
const key = clientRelayKey(env)!

test('a relay signed with the shared key is believed', () => {
  const h = new Headers({
    'x-softo-client-ip': '198.51.100.7',
    'x-softo-client-ua': 'Mozilla/5.0 buyer',
    'x-softo-client-sig': signClient(key, '198.51.100.7', 'Mozilla/5.0 buyer'),
    'x-real-ip': '127.0.0.1',
  })
  assert.deepEqual(eventClient(h, env), { ip: '198.51.100.7', userAgent: 'Mozilla/5.0 buyer', relayed: true })
})

test('an unsigned x-softo-client-ip is ignored: the proxy-observed address is used', () => {
  const h = new Headers({
    'x-softo-client-ip': '1.2.3.4',
    'x-softo-client-ua': 'spoof',
    'x-real-ip': '203.0.113.50',
    'user-agent': 'curl/8',
  })
  assert.deepEqual(eventClient(h, env), { ip: '203.0.113.50', userAgent: 'curl/8', relayed: false })
})

test('a wrong, malformed or replayed-for-another-IP signature is ignored', () => {
  const good = signClient(key, '198.51.100.7', 'ua')
  for (const [ip, ua, sig] of [
    ['1.2.3.4', 'ua', good], // signature of another IP
    ['198.51.100.7', 'other ua', good], // UA changed
    ['198.51.100.7', 'ua', signClient('not-the-key', '198.51.100.7', 'ua')],
    ['198.51.100.7', 'ua', 'zz'],
    ['198.51.100.7', 'ua', ''],
  ]) {
    const h = new Headers({
      'x-softo-client-ip': ip!,
      'x-softo-client-ua': ua!,
      'x-softo-client-sig': sig!,
      'x-real-ip': '203.0.113.50',
    })
    assert.equal(eventClient(h, env).ip, '203.0.113.50', `${ip} ${ua} ${sig}`)
    assert.equal(eventClient(h, env).relayed, false)
  }
})

test('without SHOPNEX_SECRET or MARKETING_PROXY_TOKEN the relay headers are never believed', () => {
  const sig = signClient('anything', '1.2.3.4', '')
  const h = new Headers({ 'x-softo-client-ip': '1.2.3.4', 'x-softo-client-sig': sig, 'x-real-ip': '203.0.113.50' })
  assert.equal(clientRelayKey({}), null)
  assert.equal(eventClient(h, {}).ip, '203.0.113.50')
})

test('MARKETING_PROXY_TOKEN, when set, is the key', () => {
  assert.equal(clientRelayKey({ ...env, MARKETING_PROXY_TOKEN: 'tok' }), 'tok')
})

test('proxy address: only the entries our proxy added, never the visitor-written leftmost X-Forwarded-For', () => {
  const h = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.50' })
  assert.equal(proxiedIp(h, {}), '203.0.113.50')
  assert.equal(
    proxiedIp(new Headers({ 'x-forwarded-for': '6.6.6.6, 198.51.100.1, 203.0.113.50' }), {
      VISITORS_TRUSTED_HOPS: '2',
    }),
    '198.51.100.1',
  )
  assert.equal(proxiedIp(new Headers({ 'x-real-ip': 'not-an-ip' }), {}), '')
  assert.equal(proxiedIp(new Headers(), {}), '')
})

test('the storefront signs exactly what ShopNex verifies (same key derivation on both sides)', () => {
  const relayed = new Headers(relayHeaders('198.51.100.7', 'Mozilla/5.0 '.repeat(80), env))
  const client = eventClient(relayed, env)
  assert.equal(client.relayed, true)
  assert.equal(client.ip, '198.51.100.7')
  assert.equal(client.userAgent.length, 500)
  // Without a key the storefront sends no signature, and ShopNex falls back to the proxy address
  assert.equal(relayHeaders('198.51.100.7', 'ua', {})['x-softo-client-sig'], undefined)
})

test('the storefront takes the buyer IP from nginx, not from what the visitor wrote', () => {
  assert.equal(
    buyerIp(new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.50', 'x-real-ip': '203.0.113.50' }), '127.0.0.1', {}),
    '203.0.113.50',
  )
  assert.equal(buyerIp(new Headers({ 'x-real-ip': '203.0.113.50' }), '127.0.0.1', {}), '203.0.113.50')
  assert.equal(buyerIp(new Headers(), '::ffff:192.0.2.4', {}), '192.0.2.4')
})
