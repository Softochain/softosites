// The outbox on the embedded database: sealed settings, dedup, retries, the purchase hook and the browser beacon.
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
process.env.MARKETING_WORKER = 'off'

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import type { FetchLike } from '../src/sender'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shops } = await import('@shopnex/core/schema')
const { eq } = await import('drizzle-orm')
const { marketingEvents, marketingSettings } = await import('../src/marketing.schema')
const { getSettings, saveSettings, credentials } = await import('../src/settings')
const { enqueue, processDue, RETRY_DELAYS_S } = await import('../src/queue')
const { onOrderCreated, purchaseEvent } = await import('../src/purchase')
const { ingestBeacon, BeaconError } = await import('../src/beacon')
const { hashEmail } = await import('../src/hash')

const META_TOKEN = 'EAAdemoTOKENnotreal123'
let n = 0
async function shop(opts: { meta?: boolean; ga4?: boolean; respectConsent?: boolean } = {}) {
  const id = `mk-${Date.now().toString(36)}-${++n}`
  await db.insert(shops).values({ id, name: 'Demo', slug: id })
  await saveSettings(
    db,
    id,
    {
      respectConsent: opts.respectConsent ?? true,
      phoneCountryCode: '880',
      meta: { enabled: true, pixelId: '1234567890', serverSide: opts.meta ?? true },
      ga4: { enabled: true, measurementId: 'G-ABC1234', serverSide: opts.ga4 ?? false },
    },
    { metaAccessToken: META_TOKEN, ...(opts.ga4 && { ga4ApiSecret: 'demoGaSecret456' }) },
  )
  return id
}

function mock(...statuses: number[]) {
  const calls: { url: string; body: string }[] = []
  let i = 0
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, body: init.body })
    const status = statuses[Math.min(i++, statuses.length - 1)]!
    return { ok: status < 300, status, text: async () => (status < 300 ? '{"events_received":1}' : '{"error":"x"}') }
  }
  return { fetch, calls }
}

const ev = (eventId: string) => ({ name: 'AddToCart' as const, eventId, time: 1_766_000_000, value: 5, currency: 'BDT', user: {} })
const row = async (id: string) => (await db.select().from(marketingEvents).where(eq(marketingEvents.id, id)))[0]!
const makeDue = (id: string) => db.update(marketingEvents).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(marketingEvents.id, id))

before(async () => {
  await prepareDatabase()
})

test('tokens are sealed at rest and only reported as set', async () => {
  const id = await shop()
  const view = await getSettings(db, id)
  assert.deepEqual(view.secrets, { meta: true, ga4: false, tiktok: false })
  assert.ok(!JSON.stringify(view).includes(META_TOKEN))
  const [raw] = await db.select().from(marketingSettings).where(eq(marketingSettings.shopId, id))
  assert.ok(raw!.metaAccessToken && !raw!.metaAccessToken.includes(META_TOKEN), 'stored encrypted')
  assert.equal((await credentials(db, id)).metaAccessToken, META_TOKEN)
  // undefined keeps the token, null removes it
  await saveSettings(db, id, view.config, {})
  assert.equal((await getSettings(db, id)).secrets.meta, true)
  await saveSettings(db, id, view.config, { metaAccessToken: null })
  assert.equal((await getSettings(db, id)).secrets.meta, false)
})

test('the same event id is queued once per platform (dedup)', async () => {
  const id = await shop()
  const first = await enqueue(db, id, ['meta', 'ga4'], ev('ev_dedup_1'))
  assert.deepEqual(first.map((r) => r.platform), ['meta'], 'GA4 only gets purchases from the server')
  const again = await enqueue(db, id, ['meta'], ev('ev_dedup_1'))
  assert.equal(again.length, 0)
  const rows = await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))
  assert.equal(rows.length, 1)
})

test('success, retry with back-off, and failure for good', async () => {
  const id = await shop()
  const [ok] = await enqueue(db, id, ['meta'], ev('ev_ok_0001'))
  const okRun = mock(200)
  const res = await processDue(db, { fetch: okRun.fetch, ids: [ok!.id] })
  assert.equal(res.get(ok!.id)!.ok, true)
  assert.equal((await row(ok!.id)).status, 'succeeded')
  assert.equal(JSON.parse(okRun.calls[0]!.body).data[0].event_id, 'ev_ok_0001')

  const [flaky] = await enqueue(db, id, ['meta'], ev('ev_flaky_01'))
  const now = new Date()
  await processDue(db, { fetch: mock(503).fetch, ids: [flaky!.id], now: () => now })
  let r = await row(flaky!.id)
  assert.equal(r.status, 'pending')
  assert.equal(r.attempts, 1)
  assert.equal(r.nextAttemptAt.getTime(), now.getTime() + RETRY_DELAYS_S[0]! * 1000)
  assert.equal(r.responseStatus, 503)
  // Not due yet: a pass leaves it alone
  assert.equal((await processDue(db, { fetch: mock(200).fetch, ids: [flaky!.id] })).size, 0)
  await makeDue(flaky!.id)
  await processDue(db, { fetch: mock(200).fetch, ids: [flaky!.id] })
  r = await row(flaky!.id)
  assert.deepEqual([r.status, r.attempts], ['succeeded', 2])

  const [bad] = await enqueue(db, id, ['meta'], ev('ev_bad_0001'))
  await processDue(db, { fetch: mock(400).fetch, ids: [bad!.id] })
  r = await row(bad!.id)
  assert.deepEqual([r.status, r.attempts], ['failed', 1])
  assert.ok(!(r.lastError ?? '').includes(META_TOKEN))

  const [down] = await enqueue(db, id, ['meta'], ev('ev_down_001'))
  for (let i = 0; i <= RETRY_DELAYS_S.length; i++) {
    await makeDue(down!.id)
    await processDue(db, { fetch: mock(500).fetch, ids: [down!.id] })
  }
  r = await row(down!.id)
  assert.deepEqual([r.status, r.attempts], ['failed', RETRY_DELAYS_S.length + 1])
})

test('an event for a platform without a token is skipped, not retried', async () => {
  const id = await shop()
  const [e] = await enqueue(db, id, ['meta'], ev('ev_skip_001'))
  await saveSettings(db, id, (await getSettings(db, id)).config, { metaAccessToken: null })
  const run = mock(200)
  await processDue(db, { fetch: run.fetch, ids: [e!.id] })
  assert.equal((await row(e!.id)).status, 'skipped')
  assert.equal(run.calls.length, 0)
})

const order = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'Test@Example.com',
  phone: '01712345678',
  currency: 'BDT',
  totalCents: 150000,
  customerId: null,
  createdAt: new Date('2026-12-20T10:00:00Z'),
  items: [{ productId: 'p1', variantId: 'v1', title: 'Shirt', variantTitle: 'Red', sku: 'S1', unitPriceCents: 75000, quantity: 2 }],
}

test('a new order queues Purchase with the shared event id and hashed customer data', async () => {
  const id = await shop({ ga4: true })
  await onOrderCreated(db, id, async () => order)
  const rows = await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))
  assert.deepEqual(rows.map((r) => r.platform).sort(), ['ga4', 'meta'])
  for (const r of rows) {
    assert.equal(r.eventId, `order_${order.id}`)
    const payload = JSON.stringify(r.payload)
    assert.ok(!payload.includes('Example.com') && !payload.includes('01712345678'), 'no plain email or phone stored')
    assert.equal((r.payload as { user: { em: string } }).user.em, hashEmail('test@example.com'))
  }
  // Placed twice (a retried hook): still one row per platform
  await onOrderCreated(db, id, async () => order)
  assert.equal((await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))).length, 2)
  assert.equal(purchaseEvent(order, '880').value, 1500)
})

test('a shop without server-side events queues nothing for an order', async () => {
  const id = await shop({ meta: false })
  await onOrderCreated(db, id, async () => order)
  assert.equal((await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))).length, 0)
})

test('the browser beacon is validated and respects consent', async () => {
  const id = await shop()
  const client = { ip: '203.0.113.7', userAgent: 'Demo UA' }
  const base = { event: 'Lead', eventId: 'ev_lead_0001', url: 'https://demo.example/', ids: { fbp: 'fb.1.1.2' }, lead: { email: 'Test@Example.com' } }
  assert.equal(await ingestBeacon(db, id, { ...base, consent: { analytics: true, marketing: false } }, client), 0, 'no marketing consent: nothing sent')
  assert.equal(await ingestBeacon(db, id, { ...base, consent: { analytics: true, marketing: true } }, client), 1)
  const [r] = await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))
  const user = (r!.payload as { user: Record<string, string> }).user
  assert.equal(user.em, hashEmail('test@example.com'))
  assert.equal(user.fbp, 'fb.1.1.2')
  assert.equal(user.ip, '203.0.113.7')
  await assert.rejects(ingestBeacon(db, id, { ...base, event: 'Purchase', consent: { analytics: true, marketing: true } }, client), BeaconError, 'Purchase only comes from the order')
  await assert.rejects(ingestBeacon(db, id, { ...base, eventId: '<x>', consent: { analytics: true, marketing: true } }, client), BeaconError)
})

test("a landing-page order's server Purchase reuses the page's event id and click ids (one count on Meta)", async () => {
  const { sql } = await import('drizzle-orm')
  const id = await shop()
  const landingOrder = { ...order, id: '00000000-0000-4000-8000-0000000000aa' }
  await onOrderCreated(db, id, async () => landingOrder)
  // What modules/landing records for the same order, with the id its browser Purchase used
  await db.execute(sql`insert into landing_orders (shop_id, order_id, order_number, event_id, attribution, total_cents, currency)
    values (${id}, ${landingOrder.id}, 1042, 'lp_evt_demo_42', ${JSON.stringify({ fbp: 'fb.1.1.DEMO', fbc: 'fb.1.1.DEMOCLICK' })}::jsonb, 150000, 'BDT')`)
  const [r] = await db.select().from(marketingEvents).where(eq(marketingEvents.shopId, id))
  const run = mock(200)
  await processDue(db, { fetch: run.fetch, ids: [r!.id] })
  const sent = JSON.parse(run.calls[0]!.body).data[0]
  assert.equal(sent.event_id, 'lp_evt_demo_42')
  assert.equal(sent.user_data.fbp, 'fb.1.1.DEMO')
  assert.equal(sent.user_data.fbc, 'fb.1.1.DEMOCLICK')
})
