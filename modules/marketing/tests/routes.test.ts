// The storefront's HTTP surface on the embedded database (single-shop mode): what a page receives never holds a
// token or a test event code, redirects answer in the shape the storefront reads, and bad beacons are refused.
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
process.env.MARKETING_WORKER = 'off'
delete process.env.TENANCY_MODE

import { test, before } from 'node:test'
import assert from 'node:assert/strict'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shops } = await import('@shopnex/core/schema')
const { marketingRoutes } = await import('../src/routes')
const { saveSettings } = await import('../src/settings')
const { createRedirect, createSnippet, clearPageCache } = await import('../src/data')
const { clientRelayKey, signClient } = await import('../src/client')
const { marketingBrowserContext } = await import('../src/marketing.schema')
const { cartHash } = await import('../src/queue')
const { and, eq } = await import('drizzle-orm')

const META_TOKEN = 'EAAdemoTOKENnotreal123'
const TT_TOKEN = 'ttDemoToken789'
const GA_SECRET = 'demoGaSecret456'
let shopId = ''

before(async () => {
  await prepareDatabase()
  const first = await marketingRoutes.request('/marketing/page?path=/')
  assert.equal(first.status, 200)
  shopId = (await db.select({ id: shops.id }).from(shops))[0]!.id
  await saveSettings(
    db,
    shopId,
    {
      respectConsent: true,
      ga4: { enabled: true, measurementId: 'G-ABC1234', serverSide: true },
      meta: { enabled: true, pixelId: '1234567890', serverSide: true, testEventCode: 'TEST12345' },
      tiktok: { enabled: true, pixelId: 'CABCDEFGHIJ1234567', serverSide: true, testEventCode: 'TEST67890' },
      verification: { google: 'demo-google' },
    },
    { metaAccessToken: META_TOKEN, tiktokAccessToken: TT_TOKEN, ga4ApiSecret: GA_SECRET },
  )
  await createSnippet(db, shopId, {
    name: 'Chat widget',
    location: 'body_end',
    code: '<script>chat()</script>',
    consent: 'analytics',
  })
  clearPageCache()
})

test('GET /marketing/page: public settings only', async () => {
  const res = await marketingRoutes.request('/marketing/page?path=/&template=index', {
    headers: { host: 'demo.example' },
  })
  assert.equal(res.status, 200)
  const text = await res.text()
  for (const secret of [META_TOKEN, TT_TOKEN, GA_SECRET, 'TEST12345', 'TEST67890'])
    assert.ok(!text.includes(secret), `leaked ${secret}`)
  const page = JSON.parse(text)
  assert.equal(page.tracking, true)
  assert.match(page.head, /google-site-verification" content="demo-google"/)
  assert.match(page.bodyEnd, /<script type="text\/plain" data-consent="analytics"\s*>chat\(\)<\/script>/)
})

test('GET /marketing/redirect: the target and status of a saved redirect', async () => {
  await createRedirect(db, shopId, { fromPath: '/old-offer', toUrl: '/products/new-offer', status: 301 })
  const res = await marketingRoutes.request('/marketing/redirect?path=/old-offer')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { to: '/products/new-offer', status: 301 })
  assert.equal((await marketingRoutes.request('/marketing/redirect?path=/nothing-here')).status, 404)
})

test('POST /marketing/events: size, JSON and shape are checked', async () => {
  const post = (body: string) =>
    marketingRoutes.request('/marketing/events', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'x-softo-client-ip': '203.0.113.9' },
    })
  assert.equal((await post('x'.repeat(17_000))).status, 413)
  assert.equal((await post('{nope')).status, 400)
  assert.equal((await post('{"event":"Purchase"}')).status, 400)
  const ok = await post(
    JSON.stringify({
      event: 'AddToCart',
      eventId: 'ev_route_0001',
      consent: { analytics: true, marketing: true },
      value: 5,
      currency: 'BDT',
    }),
  )
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { ok: true, queued: 2 })
})

test('POST /marketing/events: a direct caller cannot choose the buyer IP; the signed storefront relay can', async () => {
  const send = (cart: string, headers: Record<string, string>) =>
    marketingRoutes.request('/marketing/events', {
      method: 'POST',
      body: JSON.stringify({
        event: 'ViewContent',
        eventId: `ev_ip_${cart}`,
        consent: { analytics: true, marketing: true },
        cart,
      }),
      headers: { 'content-type': 'application/json', ...headers },
    })
  const storedIp = async (cart: string) =>
    (
      await db
        .select()
        .from(marketingBrowserContext)
        .where(and(eq(marketingBrowserContext.shopId, shopId), eq(marketingBrowserContext.cartHash, cartHash(cart))))
    )[0]?.ip

  // Spoofed header straight at the API (through nginx, which sets X-Real-IP to the real peer)
  assert.equal(
    (await send('cart_spoofed_1', { 'x-softo-client-ip': '6.6.6.6', 'x-real-ip': '203.0.113.77' })).status,
    200,
  )
  assert.equal(await storedIp('cart_spoofed_1'), '203.0.113.77')

  // Forged signature
  assert.equal(
    (
      await send('cart_spoofed_2', {
        'x-softo-client-ip': '6.6.6.6',
        'x-softo-client-sig': 'a'.repeat(64),
        'x-real-ip': '203.0.113.77',
      })
    ).status,
    200,
  )
  assert.equal(await storedIp('cart_spoofed_2'), '203.0.113.77')

  // The storefront server's relay, signed with the key derived from SHOPNEX_SECRET
  const key = clientRelayKey()!
  const ok = await send('cart_relayed_1', {
    'x-softo-client-ip': '198.51.100.7',
    'x-softo-client-ua': 'Buyer UA',
    'x-softo-client-sig': signClient(key, '198.51.100.7', 'Buyer UA'),
  })
  assert.equal(ok.status, 200)
  assert.equal(await storedIp('cart_relayed_1'), '198.51.100.7')
})
