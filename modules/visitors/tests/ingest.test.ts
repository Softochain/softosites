// The ingest end to end on the embedded database: the real tracker (run in a fake browser) posts to the real route; hits
// are batched, geo-located, parsed and stored per shop. Also: bots, validation, rate limits, tenant isolation of every
// admin view, IP masking, rollups, retention, the order link and the live stream.
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
process.env.TENANCY_MODE = 'multi'
process.env.ROOT_DOMAIN = 'sites.example.test'
process.env.APP_URL = 'https://app.example.test'
process.env.VISITORS_JOBS = 'off'
process.env.VISITORS_TRUSTED_HOPS = '1'
process.env.VISITORS_RATE_VISITOR_BURST = '1000'
process.env.VISITORS_RATE_VISITOR_PER_MIN = '60000'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { after, before, beforeEach, describe, test } from 'node:test'
import { buildMmdb, city } from './mmdb-writer'

const geoDir = mkdtempSync(join(tmpdir(), 'visitors-ingest-'))
process.env.VISITORS_GEOIP_DB = join(geoDir, 'city.mmdb')
writeFileSync(
  process.env.VISITORS_GEOIP_DB,
  buildMmdb({
    '103.4.144.0/22': city('BD', 'Bangladesh', 'Dhaka Division', 'Dhaka', 23.7104, 90.4074),
    '27.147.128.0/17': city('BD', 'Bangladesh', 'Chittagong', 'Chattogram', 22.3384, 91.8317),
  }),
)

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { sql, eq } = await import('drizzle-orm')
const { shops } = await import('@shopnex/core/schema')
const { createRouterClient } = await import('@orpc/server')
const { configureRpc } = await import('@shopnex/rpc')
const { visitorsRoutes, resetShopCache } = await import('../src/routes')
const { visitorsRouter } = await import('../src/visitors.router')
const { visitorHits, visitorDaily, visitorConversions } = await import('../src/visitors.schema')
const { flush } = await import('../src/store')
const { resetLive } = await import('../src/live')
const { resetSettingsCache } = await import('../src/settings')
const { perIp } = await import('../src/rate-limit')
const { runRetention, runRollup, runConversions, rollupDay, localDay } = await import('../src/jobs')
const { TRACKER_JS } = await import('../src/tracker')

const ANDROID = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36'
const FB_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/447.0.0.37.107;FBBV/563456789]'
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'

let n = 0
const uid = () => `${Date.now().toString(36)}${(++n).toString(36)}`
const vid = () => `v${uid()}xxxxxxxx`.slice(0, 20)

async function makeShop(label: string) {
  const id = randomUUID()
  await db.insert(shops).values({ id, name: `Shop ${label}`, slug: `vt-${label}-${uid()}` })
  const [shop] = await db.select().from(shops).where(eq(shops.id, id))
  return shop!
}

/** POST a hit the way nginx forwards it: host preserved, client address appended to X-Forwarded-For */
function post(slug: string, body: unknown, opts: { ip?: string; ua?: string; origin?: string | null; raw?: string } = {}) {
  const host = `${slug}.sites.example.test`
  const headers: Record<string, string> = {
    host,
    'x-forwarded-host': host,
    'x-forwarded-for': `6.6.6.6, ${opts.ip ?? '103.4.145.2'}`,
    'user-agent': opts.ua ?? ANDROID,
    'content-type': 'text/plain;charset=UTF-8',
  }
  if (opts.origin !== null) headers.origin = opts.origin ?? `https://${host}`
  return visitorsRoutes.request('/visitors/hit', { method: 'POST', headers, body: opts.raw ?? JSON.stringify(body) })
}
const hit = (slug: string, v: string, s: string, path = '/', extra: Record<string, unknown> = {}) => ({
  k: 'pv',
  u: `https://${slug}.sites.example.test${path}`,
  v,
  s,
  w: '390x844',
  t: 'Page',
  ...extra,
})

/** The admin of `shopId` with `role`, calling the real procedures */
function as(shop: typeof shops.$inferSelect, role: 'owner' | 'admin' | 'member' = 'owner') {
  configureRpc({
    session: () => Promise.resolve({ session: { activeOrganizationId: shop.id }, user: { id: 'u1', email: 'o@vt.example' } } as never),
    adminShop: () => Promise.resolve({ shop, role, superAdmin: false }),
    token: () => Promise.resolve(null),
    hasScope: () => false,
  })
  return createRouterClient(visitorsRouter, { context: { headers: new Headers() } as never })
}

before(async () => {
  await prepareDatabase()
})
beforeEach(() => {
  resetLive()
  resetShopCache()
  resetSettingsCache()
})
after(async () => {
  rmSync(geoDir, { recursive: true, force: true })
})

describe('ingest', () => {
  test('a page view is stored with geo, device, source and screen; the response is 204 no-store', async () => {
    const shop = await makeShop('a')
    const v = vid()
    const res = await post(shop.slug, hit(shop.slug, v, 'sess0001', '/products/saree?utm_source=fb&utm_campaign=eid&fbclid=Iw1', { r: 'https://l.facebook.com/' }), {
      ua: FB_IOS,
    })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    await flush()
    const [row] = await db.select().from(visitorHits).where(eq(visitorHits.visitorId, v))
    assert.ok(row)
    assert.equal(row.shopId, shop.id)
    assert.equal(row.ip, '103.4.145.2', 'the rightmost forwarded address, not the spoofed one')
    assert.deepEqual([row.country, row.region, row.city], ['BD', 'Dhaka Division', 'Dhaka'])
    assert.deepEqual([row.device, row.os, row.browser], ['mobile', 'iOS', 'Facebook'])
    assert.deepEqual([row.source, row.campaign, row.clickId], ['Facebook', 'eid', 'fbclid'])
    assert.deepEqual([row.screenW, row.screenH], [390, 844])
    assert.equal(row.path, '/products/saree?utm_source=fb&utm_campaign=eid&fbclid=Iw1')
  })

  test('the next page of the same visit keeps its source', async () => {
    const shop = await makeShop('src')
    const v = vid()
    await post(shop.slug, hit(shop.slug, v, 'sess0002', '/?utm_source=tiktok&utm_campaign=launch'))
    await post(shop.slug, hit(shop.slug, v, 'sess0002', '/cart', { r: `https://${shop.slug}.sites.example.test/` }))
    await flush()
    const rows = await db.select().from(visitorHits).where(eq(visitorHits.visitorId, v)).orderBy(visitorHits.id)
    assert.deepEqual(
      rows.map((r) => [r.path, r.source, r.campaign]),
      [
        ['/?utm_source=tiktok&utm_campaign=launch', 'TikTok', 'launch'],
        ['/cart', 'TikTok', 'launch'],
      ],
    )
  })

  test('bots and automated browsers are dropped silently', async () => {
    const shop = await makeShop('bot')
    const v = vid()
    assert.equal((await post(shop.slug, hit(shop.slug, v, 'sess0003'), { ua: GOOGLEBOT })).status, 204)
    assert.equal((await post(shop.slug, hit(shop.slug, v, 'sess0003', '/', { d: 1 }))).status, 204)
    await flush()
    assert.equal((await db.select().from(visitorHits).where(eq(visitorHits.visitorId, v))).length, 0)
  })

  test('invalid payloads, oversize bodies and pages of another site are refused', async () => {
    const shop = await makeShop('bad')
    const other = await makeShop('other')
    assert.equal((await post(shop.slug, null, { raw: 'not json' })).status, 400)
    assert.equal((await post(shop.slug, { ...hit(shop.slug, vid(), 'sess0004'), v: '<x>' })).status, 400)
    assert.equal((await post(shop.slug, null, { raw: 'x'.repeat(5000) })).status, 413)
    // a page of shop B posted with shop A's origin
    assert.equal((await post(shop.slug, hit(other.slug, vid(), 'sess0004'))).status, 400)
    // no Origin header: the page must be on the requested host
    assert.equal((await post(shop.slug, hit(other.slug, vid(), 'sess0004'), { origin: null })).status, 400)
    assert.equal((await post(shop.slug, { ...hit(shop.slug, vid(), 'sess0004'), u: 'javascript:alert(1)' })).status, 400)
  })

  test('unknown hosts are ignored', async () => {
    const res = await post('no-such-shop', hit('no-such-shop', vid(), 'sess0005'))
    assert.equal(res.status, 204)
  })

  test('rate limit per IP answers 429 past the burst', async () => {
    const shop = await makeShop('rl')
    const ip = '27.147.200.9'
    let limited = 0
    for (let i = 0; i < perIp.burst + 5; i++) {
      const res = await post(shop.slug, hit(shop.slug, vid(), 'sess0006'), { ip })
      if (res.status === 429) limited++
    }
    assert.equal(limited, 5)
    // another address is not affected
    assert.equal((await post(shop.slug, hit(shop.slug, vid(), 'sess0006'), { ip: '27.147.200.10' })).status, 204)
    await flush()
  })

  test('the real tracker script, run in a fake browser, produces hits the route accepts', async () => {
    const shop = await makeShop('trk')
    const origin = `https://${shop.slug}.sites.example.test`
    const sent: { url: string; body: string }[] = []
    const store = () => {
      const m = new Map<string, string>()
      return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)) }
    }
    const cart = randomUUID()
    const local = store()
    local.setItem('shopnex-cart', cart)
    const win: Record<string, unknown> = {
      localStorage: local,
      sessionStorage: store(),
      softoTrack: Object.assign(() => {}, { q: [['lead', 1500]] }),
      addEventListener: () => {},
    }
    const ctx = {
      window: win,
      document: {
        querySelector: () => ({ content: origin }),
        referrer: 'https://www.google.com/',
        title: 'Home',
        visibilityState: 'visible',
      },
      navigator: { sendBeacon: (url: string, body: string) => (sent.push({ url, body }), true), language: 'bn-BD', maxTouchPoints: 5 },
      location: { href: `${origin}/?utm_source=fb`, origin },
      screen: { width: 412, height: 915 },
      history: { pushState() {} },
      setInterval: () => 0,
      setTimeout: () => 0,
      JSON,
      Math,
      Date,
    }
    runInNewContext(TRACKER_JS, ctx)
    assert.equal(sent.length, 2, 'a page view, then the queued event')
    assert.equal(sent[0]!.url, `${origin}/api/visitors/hit`)
    ;(win.softoTrack as (e: string, v?: number) => void)('add_to_cart', 99900)
    for (const s of sent) assert.equal((await post(shop.slug, null, { raw: s.body })).status, 204)
    await flush()
    const rows = await db.select().from(visitorHits).where(eq(visitorHits.shopId, shop.id)).orderBy(visitorHits.id)
    assert.deepEqual(
      rows.map((r) => [r.kind, r.event, r.value]),
      [
        ['pv', null, null],
        ['ev', 'lead', 1500],
        ['ev', 'add_to_cart', 99900],
      ],
    )
    assert.equal(rows[0]!.cartId, cart)
    assert.equal(rows[0]!.lang, 'bn-BD')
    assert.deepEqual([rows[0]!.screenW, rows[0]!.screenH], [412, 915])
    assert.equal(new Set(rows.map((r) => r.visitorId)).size, 1)
    assert.equal(rows[0]!.source, 'Facebook')
  })
})

describe('admin views', () => {
  test('tenant isolation: each shop sees only its own visitors, totals and settings', async () => {
    const a = await makeShop('iso-a')
    const b = await makeShop('iso-b')
    for (let i = 0; i < 3; i++) await post(a.slug, hit(a.slug, vid(), `sessA${i}xx`, '/a'))
    await post(b.slug, hit(b.slug, vid(), 'sessB0xx', '/b'), { ip: '27.147.200.9' })
    await flush()

    const liveA = await as(a).liveSnapshot()
    const liveB = await as(b).liveSnapshot()
    assert.equal(liveA.count, 3)
    assert.equal(liveB.count, 1)
    assert.ok(liveA.visitors.every((v) => v.path === '/a'))
    assert.equal(liveB.visitors[0]!.city, 'Chattogram')

    const ovA = await as(a).overview({})
    const ovB = await as(b).overview({})
    assert.deepEqual([ovA.totals.pageviews, ovA.totals.visitors], [3, 3])
    assert.deepEqual([ovB.totals.pageviews, ovB.totals.visitors], [1, 1])
    const pagesB = await as(b).breakdown({ dim: 'page' })
    assert.deepEqual(pagesB.rows.map((r) => r.key), ['/b'])

    await as(a).updateSettings({ maskIp: true })
    assert.equal((await as(a).settings()).maskIp, true)
    assert.equal((await as(b).settings()).maskIp, false, "one shop's setting does not touch another")
  })

  test('IP masking: the setting masks what is stored and shown; members always see masked IPs', async () => {
    const shop = await makeShop('mask')
    const v = vid()
    await post(shop.slug, hit(shop.slug, v, 'sessM0xx'))
    assert.equal((await as(shop, 'owner').liveSnapshot()).visitors[0]!.ip, '103.4.145.2')
    assert.equal((await as(shop, 'member').liveSnapshot()).visitors[0]!.ip, '103.4.145.0')
    await assert.rejects(as(shop, 'member').updateSettings({ maskIp: true }), 'members cannot change settings')
    await as(shop, 'owner').updateSettings({ maskIp: true })
    resetSettingsCache()
    const v2 = vid()
    await post(shop.slug, hit(shop.slug, v2, 'sessM1xx'))
    await flush()
    const [row] = await db.select().from(visitorHits).where(eq(visitorHits.visitorId, v2))
    assert.equal(row!.ip, '103.4.145.0')
    assert.ok((await as(shop, 'owner').liveSnapshot()).visitors.every((x) => x.ip === '103.4.145.0'))
  })

  test('settings are validated', async () => {
    const shop = await makeShop('set')
    await assert.rejects(as(shop).updateSettings({ retentionDays: 0 }))
    await assert.rejects(as(shop).updateSettings({ timezone: 'Mars/Olympus' }))
    const s = await as(shop).updateSettings({ retentionDays: 90, timezone: 'Asia/Dhaka' })
    assert.deepEqual([s.retentionDays, s.timezone], [90, 'Asia/Dhaka'])
  })
})

describe('jobs', () => {
  test('rollup counts pageviews, visitors and sessions per day and dimension, sessions by their first source', async () => {
    const shop = await makeShop('roll')
    const v1 = vid()
    const v2 = vid()
    await post(shop.slug, hit(shop.slug, v1, 'sessR1xx', '/?utm_source=google&utm_campaign=brand'))
    await post(shop.slug, hit(shop.slug, v1, 'sessR1xx', '/p/1'))
    await post(shop.slug, hit(shop.slug, v2, 'sessR2xx', '/p/1'), { ua: FB_IOS })
    assert.ok((await runRollup()) >= 1)
    const day = localDay(new Date(), 'Asia/Dhaka')
    const rows = await db
      .select()
      .from(visitorDaily)
      .where(sql`${visitorDaily.shopId} = ${shop.id} and ${visitorDaily.day} = ${day}::date`)
    const get = (dim: string, key: string) => rows.find((r) => r.dim === dim && r.key === key)
    assert.deepEqual([get('', '')?.pageviews, get('', '')?.visitors, get('', '')?.sessions], [3, 2, 2])
    assert.deepEqual([get('page', '/p/1')?.pageviews, get('page', '/p/1')?.visitors], [2, 2])
    assert.equal(get('source', 'Google')?.sessions, 1)
    assert.equal(get('source', 'Direct')?.sessions, 1)
    assert.equal(get('campaign', 'brand')?.pageviews, 2, "the session's second page counts for its campaign")
    assert.equal(get('device', 'mobile')?.visitors, 2)
    assert.equal(get('browser', 'Facebook')?.visitors, 1)
    // recomputing is idempotent
    await rollupDay(shop.id, day)
    const again = await db.select().from(visitorDaily).where(sql`${visitorDaily.shopId} = ${shop.id}`)
    assert.equal(again.length, rows.length)
  })

  test('retention deletes raw hits past the shop setting and keeps the daily rollups', async () => {
    const shop = await makeShop('ret')
    const keep = await makeShop('ret-keep')
    await as(shop).updateSettings({ retentionDays: 7 })
    const old = new Date(Date.now() - 10 * 86_400_000)
    const base = { sessionId: 'sessOLDx', path: '/', source: 'Direct' }
    await db.insert(visitorHits).values([
      { ...base, shopId: shop.id, ts: old, visitorId: 'oldvisitor1' },
      { ...base, shopId: shop.id, ts: new Date(), visitorId: 'newvisitor1' },
      // default retention 30 days: a 10-day-old hit of another shop stays
      { ...base, shopId: keep.id, ts: old, visitorId: 'oldvisitor2' },
    ])
    await rollupDay(shop.id, localDay(old, 'Asia/Dhaka'))
    const deleted = await runRetention()
    assert.ok(deleted >= 1)
    const left = await db.select().from(visitorHits).where(sql`${visitorHits.visitorId} in ('oldvisitor1','newvisitor1','oldvisitor2')`)
    assert.deepEqual(left.map((r) => r.visitorId).sort(), ['newvisitor1', 'oldvisitor2'])
    const daily = await db.select().from(visitorDaily).where(sql`${visitorDaily.shopId} = ${shop.id} and dim = ''`)
    assert.equal(daily.length, 1, 'the rollup of the deleted day is kept')
    assert.equal(daily[0]!.pageviews, 1)
  })

  test('an order placed from a tracked cart is linked to its visit and first-touch source', async () => {
    const shop = await makeShop('conv')
    const other = await makeShop('conv-other')
    const created = (await db.execute(sql`
      insert into channels (shop_id, handle, name, type) values (${shop.id}, 'online-store', 'Online Store', 'online_store') returning id`)) as unknown as {
      rows: { id: string }[]
    }
    const channelId = created.rows[0]!.id
    const orderId = randomUUID()
    const cartId = randomUUID()
    await db.execute(sql`insert into orders (id, shop_id, order_number, channel_id, email, subtotal_cents, total_cents, currency)
      values (${orderId}, ${shop.id}, 1001, ${channelId}, 'b@vt.example', 150000, 165000, 'BDT')`)
    await db.execute(sql`insert into carts (id, shop_id, channel_id, token, status, order_id, expires_at)
      values (${cartId}, ${shop.id}, ${channelId}, ${'tok' + uid()}, 'completed', ${orderId}, now() + interval '1 day')`)
    const v = vid()
    await post(shop.slug, hit(shop.slug, v, 'sessC1xx', '/?utm_source=fb&utm_campaign=eid'))
    await post(shop.slug, hit(shop.slug, v, 'sessC1xx', '/checkout', { c: cartId }))
    // the same cart id posted on another shop must not link there
    await post(other.slug, hit(other.slug, vid(), 'sessC2xx', '/', { c: cartId }))
    assert.equal(await runConversions(), 1)
    assert.equal(await runConversions(), 0, 'linked once')
    const [c] = await db.select().from(visitorConversions).where(eq(visitorConversions.orderId, orderId))
    assert.deepEqual([c!.shopId, c!.visitorId, c!.source, c!.campaign, c!.totalCents], [shop.id, v, 'Facebook', 'eid', 165000])
    const view = await as(shop).conversions({})
    assert.deepEqual(view.bySource, [{ source: 'Facebook', orders: 1, revenueCents: 165000 }])
    assert.equal(view.recent[0]!.orderNumber, '1001')
    assert.equal((await as(other).conversions({})).recent.length, 0)
    const ov = await as(shop).overview({})
    assert.equal(ov.totals.orders, 1)
  })
})

describe('live stream', () => {
  test('yields a snapshot at once and another when a visitor arrives; only for its own shop', async () => {
    const shop = await makeShop('live')
    const other = await makeShop('live-other')
    const ac = new AbortController()
    const it = (await as(shop).live(undefined, { signal: ac.signal })) as AsyncIterator<{ count: number; visitors: { path: string }[] }>
    const first = await it.next()
    assert.equal(first.value.count, 0)
    const next = it.next()
    await post(other.slug, hit(other.slug, vid(), 'sessL0xx', '/elsewhere'))
    await post(shop.slug, hit(shop.slug, vid(), 'sessL1xx', '/landing/eid'))
    const second = await next
    assert.equal(second.value.count, 1)
    assert.equal(second.value.visitors[0]!.path, '/landing/eid')
    ac.abort()
    await it.return?.(undefined)
  })
})
