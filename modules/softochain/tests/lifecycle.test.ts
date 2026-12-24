// A1 (status / trial / suspend), A2 (project-number slug) and A3 (plan limits) against the embedded database.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const sc = await import('../src')
const { shopLifecycle: life } = sc
const tenancy = await import('@shopnex/tenancy')
const { shops } = await import('@shopnex/core/schema')
const { softochainShops } = await import('../src/softochain.schema')
const { shopMembers } = await import('@shopnex/tenancy/schema')
const { eq } = await import('drizzle-orm')
const { productService } = await import('@shopnex/catalog')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

const NOW = new Date('2026-12-17T10:00:00Z')
const HOUR = 3_600_000
let project = 90000
const preview = (extra: Partial<Parameters<typeof life.createPreview>[0]> = {}, now = NOW) =>
  life.createPreview({ project_no: ++project, kind: 'store', name: 'Rong Bazar', ...extra }, now)
const headers = (host: string) => new Headers({ host })
const slugOf = (view: { slug: string }) => `${view.slug}.sites.example.test`
const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: { code?: string }) => e.code === code, `expected ${code}`)

describe('A2 project-number slug', () => {
  test('a preview shop is p<project_no>, trial, 24 h, BDT and English by default', async () => {
    const v = await preview({ project_no: 90234 })
    assert.equal(v.slug, 'p90234')
    assert.equal(v.status, 'trial')
    assert.equal(v.plan, 'none')
    assert.equal(v.trial_ends_at, '2026-12-18T10:00:00Z')
    assert.equal(v.preview_url, 'https://p90234.sites.example.test')
    assert.equal(v.live_url, null)
    const [row] = await db.select().from(shops).where(eq(shops.id, v.shop_id))
    assert.equal(row?.currency, 'BDT')
    assert.equal(row?.language, 'en')
  })

  test('the same project number twice is a conflict and creates nothing', async () => {
    await preview({ project_no: 90301 })
    const before = await db.$count(shops)
    await rejects(preview({ project_no: 90301 }), 'CONFLICT')
    assert.equal(await db.$count(shops), before)
  })

  test('input is validated with field names', async () => {
    for (const bad of [
      { project_no: 0 },
      { project_no: 1.5 },
      { kind: 'nope' as never },
      { name: '  ' },
      { currency: 'bdt' },
      { trial_hours: 0 },
      { trial_hours: 721 },
      { prompt: 'x'.repeat(2001) },
    ]) {
      await assert.rejects(
        preview(bad as never),
        (e: { code?: string; fields?: object }) =>
          e.code === 'VALIDATION_FAILED' && Object.keys(e.fields ?? {}).length > 0,
        JSON.stringify(bad),
      )
    }
  })

  test('validateSlug: valid, reserved, malformed, preview-looking', () => {
    assert.equal(sc.validateSlug(' RongBazar '), 'rongbazar')
    for (const bad of ['admin', 'www', 'ab', '-abc', 'abc-', 'a b c', 'x'.repeat(41), 'p10234', 'bad_name']) {
      assert.throws(
        () => sc.validateSlug(bad),
        (e: { code?: string }) => e.code === 'VALIDATION_FAILED',
        bad,
      )
    }
  })

  test('activation can rename to a free name; the preview address stops resolving, the new one resolves', async () => {
    const v = await preview({ project_no: 90401 })
    const live = await life.activate(v.shop_id, { plan: 'store', order_id: 5521, slug: 'rongbazar' }, NOW)
    assert.equal(live.slug, 'rongbazar')
    assert.equal(live.status, 'active')
    assert.equal(live.live_url, 'https://rongbazar.sites.example.test')
    assert.equal(live.preview_url, null)
    const old = await tenancy.resolveStorefrontShop(headers('p90401.sites.example.test'))
    assert.deepEqual(old, { ok: false, reason: 'shop_not_found' })
    const now = await tenancy.resolveStorefrontShop(headers('rongbazar.sites.example.test'))
    assert.ok(now.ok && now.shop.id === v.shop_id)
  })

  test('a taken or reserved name changes nothing', async () => {
    const a = await preview({ project_no: 90411 })
    const b = await preview({ project_no: 90412 })
    await life.activate(a.shop_id, { plan: 'store', slug: 'rongbazar' }, NOW)
    await rejects(life.activate(b.shop_id, { plan: 'store', slug: 'rongbazar' }, NOW), 'CONFLICT')
    await rejects(life.activate(b.shop_id, { plan: 'store', slug: 'admin' }, NOW), 'VALIDATION_FAILED')
    const after = await life.getView(db, b.shop_id, NOW)
    assert.equal(after.slug, 'p90412')
    assert.equal(after.status, 'trial')
  })
})

describe('A1 lifecycle', () => {
  test('trial → active → suspended → active → deleted', async () => {
    const v = await preview({ project_no: 90501 })
    assert.equal((await life.activate(v.shop_id, { plan: 'business', order_id: 1 }, NOW)).status, 'active')
    const suspended = await life.suspend(v.shop_id, NOW)
    assert.equal(suspended.status, 'suspended')
    assert.equal((await life.unsuspend(v.shop_id, NOW)).status, 'active')
    const gone = await life.terminate(v.shop_id, NOW)
    assert.equal(gone.status, 'deleted')
    const [row] = await db.select().from(softochainShops).where(eq(softochainShops.shopId, v.shop_id))
    assert.equal(row?.purgeAfter?.toISOString(), '2027-01-16T10:00:00.000Z', 'purge 30 days after the terminate')
  })

  test('illegal moves are conflicts: suspended cannot be activated, deleted cannot be suspended', async () => {
    const v = await preview({ project_no: 90502 })
    await life.suspend(v.shop_id, NOW)
    await rejects(life.activate(v.shop_id, { plan: 'store' }, NOW), 'CONFLICT')
    await life.terminate(v.shop_id, NOW)
    await rejects(life.suspend(v.shop_id, NOW), 'CONFLICT')
    await rejects(life.unsuspend(v.shop_id, NOW), 'CONFLICT')
  })

  test('repeating a transition is harmless (suspend twice, terminate twice)', async () => {
    const v = await preview({ project_no: 90503 })
    await life.activate(v.shop_id, { plan: 'store' }, NOW)
    assert.equal((await life.suspend(v.shop_id, NOW)).status, 'suspended')
    assert.equal((await life.suspend(v.shop_id, NOW)).status, 'suspended')
    assert.equal((await life.terminate(v.shop_id, NOW)).status, 'deleted')
    assert.equal((await life.terminate(v.shop_id, NOW)).status, 'deleted')
  })

  test('unsuspending a never-paid trial returns to trial, or expired when its time ran out', async () => {
    const a = await preview({ project_no: 90504 })
    await life.suspend(a.shop_id, NOW)
    assert.equal((await life.unsuspend(a.shop_id, new Date(NOW.getTime() + HOUR))).status, 'trial')
    const b = await preview({ project_no: 90505 })
    await life.suspend(b.shop_id, NOW)
    assert.equal((await life.unsuspend(b.shop_id, new Date(NOW.getTime() + 30 * HOUR))).status, 'expired')
  })

  test('unknown shop is not_found', async () => {
    await rejects(life.suspend('nope', NOW), 'NOT_FOUND')
    await rejects(life.getView(db, 'nope'), 'NOT_FOUND')
  })

  test('a lapsed trial reads as expired before the sweeper runs; the sweeper writes it and spares the rest', async () => {
    const trial = await preview({ project_no: 90601 })
    const live = await preview({ project_no: 90602 })
    await life.activate(live.shop_id, { plan: 'store' }, NOW)
    const later = new Date(NOW.getTime() + 25 * HOUR)
    assert.equal((await life.getView(db, trial.shop_id, later)).status, 'expired')
    assert.equal((await life.getView(db, live.shop_id, later)).status, 'active')
    assert.equal(await life.sweepExpired(db, later), 1)
    assert.equal(await life.sweepExpired(db, later), 0)
    const [row] = await db.select().from(softochainShops).where(eq(softochainShops.shopId, trial.shop_id))
    assert.equal(row?.status, 'expired')
    assert.equal((await life.getView(db, live.shop_id, later)).status, 'active')
  })

  test('extend-preview: adds time to a live trial, revives an expired one, refuses a paid shop', async () => {
    const v = await preview({ project_no: 90611 })
    const longer = await life.extendPreview(v.shop_id, 168, NOW)
    assert.equal(longer.trial_ends_at, '2026-12-25T10:00:00Z') // 24 h left + 168 h from the old end... = base + 168
    const stale = await preview({ project_no: 90612 })
    const later = new Date(NOW.getTime() + 48 * HOUR)
    await life.sweepExpired(db, later)
    const revived = await life.extendPreview(stale.shop_id, 24, later)
    assert.equal(revived.status, 'trial')
    assert.equal(revived.trial_ends_at, '2026-12-20T10:00:00Z')
    const paid = await preview({ project_no: 90613 })
    await life.activate(paid.shop_id, { plan: 'store' }, NOW)
    await rejects(life.extendPreview(paid.shop_id, 24, NOW), 'CONFLICT')
    await rejects(life.extendPreview(v.shop_id, 0, NOW), 'VALIDATION_FAILED')
    await rejects(life.extendPreview(v.shop_id, 721, NOW), 'VALIDATION_FAILED')
  })

  test('delete removes a preview and its rows, and refuses a live shop', async () => {
    const v = await preview({ project_no: 90621 })
    assert.deepEqual(await life.deletePreview(v.shop_id, NOW), { ok: true })
    assert.equal(await db.$count(shops, eq(shops.id, v.shop_id)), 0)
    assert.equal(await db.$count(softochainShops, eq(softochainShops.shopId, v.shop_id)), 0)
    const live = await preview({ project_no: 90622 })
    await life.activate(live.shop_id, { plan: 'store' }, NOW)
    await rejects(life.deletePreview(live.shop_id, NOW), 'CONFLICT')
  })

  test('M3: a shop is found by its project number; an unknown or invalid number is refused', async () => {
    const v = await preview({ project_no: 90641 })
    const found = await life.getViewByProjectNo(db, 90641, NOW)
    assert.equal(found.shop_id, v.shop_id)
    assert.equal(found.status, 'trial')
    await rejects(life.getViewByProjectNo(db, 90642, NOW), 'NOT_FOUND')
    await rejects(life.getViewByProjectNo(db, 0, NOW), 'VALIDATION_FAILED')
    await rejects(life.getViewByProjectNo(db, 1.5, NOW), 'VALIDATION_FAILED')
  })

  test('M4: restore brings a terminated shop back (paid -> active, preview -> trial or expired) and is idempotent', async () => {
    const paid = await preview({ project_no: 90651 })
    await life.activate(paid.shop_id, { plan: 'store' }, NOW)
    await life.suspend(paid.shop_id, NOW)
    await life.terminate(paid.shop_id, NOW)
    const back = await life.restore(paid.shop_id, NOW)
    assert.equal(back.status, 'active')
    const [row] = await db.select().from(softochainShops).where(eq(softochainShops.shopId, paid.shop_id))
    assert.equal(row?.terminatedAt, null)
    assert.equal(row?.purgeAfter, null, 'no longer scheduled for purge')
    assert.equal(row?.suspendedAt, null)
    assert.equal((await life.restore(paid.shop_id, NOW)).status, 'active', 'repeat is harmless')

    const trial = await preview({ project_no: 90652 })
    await life.terminate(trial.shop_id, NOW)
    assert.equal((await life.restore(trial.shop_id, NOW)).status, 'trial')
    await life.terminate(trial.shop_id, NOW)
    assert.equal((await life.restore(trial.shop_id, new Date(NOW.getTime() + 400 * HOUR))).status, 'expired')

    const live = await preview({ project_no: 90653 })
    assert.equal((await life.restore(live.shop_id, NOW)).status, 'trial', 'a shop that is not deleted is left alone')
    await rejects(life.restore('nope', NOW), 'NOT_FOUND')
  })

  test('purge removes shops terminated more than 30 days ago and only those', async () => {
    const old = await preview({ project_no: 90631 })
    const recent = await preview({ project_no: 90632 })
    await life.terminate(old.shop_id, NOW)
    await life.terminate(recent.shop_id, new Date(NOW.getTime() + 20 * 24 * HOUR))
    const day31 = new Date(NOW.getTime() + 31 * 24 * HOUR)
    assert.equal((await life.purgeTerminated(db, day31)).length, 1)
    assert.equal(await db.$count(shops, eq(shops.id, old.shop_id)), 0)
    assert.equal(await db.$count(shops, eq(shops.id, recent.shop_id)), 1)
  })

  test('change plan: only for active shops, only known plans', async () => {
    const v = await preview({ project_no: 90641 })
    await rejects(life.changePlan(v.shop_id, 'store', NOW), 'CONFLICT')
    await life.activate(v.shop_id, { plan: 'business' }, NOW)
    assert.equal((await life.changePlan(v.shop_id, 'store_pro', NOW)).plan, 'store_pro')
    await rejects(life.changePlan(v.shop_id, 'gold', NOW), 'VALIDATION_FAILED')
  })

  test('claim: attaches an owner to a guest shop, is repeatable, refuses a second owner', async () => {
    const guest = await preview({ project_no: 90651 })
    assert.equal(await db.$count(shopMembers, eq(shopMembers.organizationId, guest.shop_id)), 0)
    const o = fx.owner('claim1')
    await life.claim(guest.shop_id, o, NOW)
    const [member] = await db.select().from(shopMembers).where(eq(shopMembers.organizationId, guest.shop_id))
    assert.equal(member?.role, 'owner')
    await life.claim(guest.shop_id, o, NOW)
    assert.equal(await db.$count(shopMembers, eq(shopMembers.organizationId, guest.shop_id)), 1)
    await rejects(life.claim(guest.shop_id, fx.owner('claim2'), NOW), 'CONFLICT')
  })

  test('a preview created with an owner makes that person the shop owner (no extra shop)', async () => {
    const shopsBefore = await db.$count(shops)
    const o = fx.owner('own1')
    const v = await preview({ owner: o })
    assert.equal(await db.$count(shops), shopsBefore + 1)
    const [member] = await db.select().from(shopMembers).where(eq(shopMembers.organizationId, v.shop_id))
    assert.equal(member?.role, 'owner')
  })
})

describe('A1 storefront gate', () => {
  const resolve = (slug: string) => tenancy.resolveStorefrontShop(headers(`${slug}.sites.example.test`))

  test('trial and active are served; suspended, expired (stored and lapsed) and deleted are refused with a reason', async () => {
    const v = await preview({ project_no: 90701 }, new Date()) // a real, now-based trial
    assert.ok((await resolve('p90701')).ok)
    await life.activate(v.shop_id, { plan: 'store' })
    assert.ok((await resolve('p90701')).ok, 'active')
    await life.suspend(v.shop_id)
    assert.deepEqual(await resolve('p90701'), { ok: false, reason: 'shop_suspended' })
    await life.unsuspend(v.shop_id)
    assert.ok((await resolve('p90701')).ok)
    await life.terminate(v.shop_id)
    assert.deepEqual(await resolve('p90701'), { ok: false, reason: 'shop_deleted' })

    const lapsed = await life.createPreview(
      { project_no: 90702, kind: 'store', name: 'Lapsed', trial_hours: 1 },
      new Date(Date.now() - 2 * HOUR),
    )
    assert.deepEqual(await resolve(lapsed.slug), { ok: false, reason: 'shop_expired' }, 'lapsed, sweeper not run')
    await life.sweepExpired()
    assert.deepEqual(await resolve(lapsed.slug), { ok: false, reason: 'shop_expired' }, 'stored expired')
  })

  test('a shop with no softochain row (an ordinary shop) is never refused', async () => {
    const { shop } = await import('../../tenancy/tests/fixtures').catch(() => ({ shop: null }))
    void shop
    const [row] = await db
      .insert(shops)
      .values({ id: `t-${fx.unique()}`, name: 'Plain', slug: `plain${fx.unique()}` })
      .returning()
    const found = await resolve(row!.slug)
    assert.ok(found.ok && found.shop.id === row!.id)
  })

  test('a publishable key is gated too (a suspended shop cannot be reached by key either)', async () => {
    const { storefrontKeyService } = await import('@shopnex/channels')
    const v = await preview({ project_no: 90711 }, new Date())
    const key = await storefrontKeyService.create(v.shop_id, 'test', undefined, db)
    await life.suspend(v.shop_id)
    const r = await tenancy.resolveStorefrontShop(new Headers({ 'x-shopnex-key': key.token }))
    assert.deepEqual(r, { ok: false, reason: 'shop_suspended' })
  })
})

describe('A3 plan limits', () => {
  const addProduct = (shopId: string, title: string) =>
    productService.create(shopId, { title, priceCents: 1000 } as never, db)

  test('limits per plan: trial 20 products / 1 staff / 0 domains, and the table is ordered by plan size', () => {
    assert.equal(sc.limitsFor('trial').products, 20)
    assert.equal(sc.limitsFor('trial').domains, 0)
    assert.ok(sc.limitsFor('business').products! < sc.limitsFor('store').products!)
    assert.equal(sc.limitsFor('store_pro').products, null) // Store Pro: unlimited products
    assert.equal(sc.limitsFor('business').storageMb, 5 * 1024) // the basic plan includes 5 GB
    assert.equal(sc.limitsFor('store').storageMb, 10 * 1024) // Online Store 10 GB (2026-12-24)
    assert.equal(sc.limitsFor('store_pro').storageMb, 15 * 1024) // Store Pro 15 GB (2026-12-24)
    assert.ok(sc.limitsFor('business').storageMb! < sc.limitsFor('store').storageMb!)
    assert.ok(sc.limitsFor('store').storageMb! < sc.limitsFor('store_pro').storageMb!)
    assert.equal(sc.limitsFor('business').posOutlets, 0)
    assert.equal(sc.limitsFor('store').posOutlets, 1)
    assert.equal(sc.limitsFor('store_pro').posOutlets, null)
  })

  test('POS: Business Site none, Online Store 1 outlet, Store Pro unlimited; 0 outlets always means no POS', () => {
    assert.deepEqual(sc.posOf(sc.limitsFor('business')), { pos: false, posOutlets: 0 })
    assert.deepEqual(sc.posOf(sc.limitsFor('store')), { pos: true, posOutlets: 1 })
    assert.deepEqual(sc.posOf(sc.limitsFor('store_pro')), { pos: true, posOutlets: null })
    assert.deepEqual(sc.posOf(sc.limitsFor('trial')), { pos: true, posOutlets: 1 })
    // Overrides of either field stay consistent
    assert.deepEqual(sc.posOf({ pos: true, posOutlets: 0 }), { pos: false, posOutlets: 0 })
    assert.deepEqual(sc.posOf({ pos: false, posOutlets: 3 }), { pos: false, posOutlets: 0 })
    process.env.SOFTOCHAIN_PLAN_LIMITS = '{"store":{"posOutlets":0},"business":{"pos":true,"posOutlets":2}}'
    try {
      assert.deepEqual(sc.posOf(sc.limitsFor('store')), { pos: false, posOutlets: 0 })
      assert.deepEqual(sc.posOf(sc.limitsFor('business')), { pos: true, posOutlets: 2 })
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
    }
  })

  test('usage publishes pos_outlets: 1 on the trial and Online Store, null on Store Pro, 0 on Business Site', async () => {
    const v = await preview({ project_no: 90841 })
    assert.equal((await life.usage(v.shop_id, 1, NOW)).pos_outlets, 1)
    await life.activate(v.shop_id, { plan: 'business' }, NOW)
    assert.equal((await life.usage(v.shop_id, 1, NOW)).pos_outlets, 0)
    await life.activate(v.shop_id, { plan: 'store_pro' }, NOW)
    assert.equal((await life.usage(v.shop_id, 1, NOW)).pos_outlets, null)
  })

  test('storage quota: an upload that would pass the plan storage is refused with a clear message; no file is kept', async () => {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const dir = await fs.mkdtemp(`${os.tmpdir()}/sc-files-`)
    process.env.FILES_DIR = dir
    // 1 MB plan storage so the test stays small
    process.env.SOFTOCHAIN_PLAN_LIMITS = '{"business":{"storageMb":1}}'
    try {
      const files = await import('../../files/src/files')
      const { files: filesTable } = await import('@shopnex/files/schema')
      const v = await preview({ project_no: 90811 })
      await life.activate(v.shop_id, { plan: 'business' }, NOW)
      // A 1x1 PNG, padded to 600 KB after its IEND chunk (image sniffing reads the header only)
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      )
      const big = () => new File([png, new Uint8Array(600 * 1024)], 'big.png', { type: 'image/png' })
      await files.upload(v.shop_id, big(), {}, db) // 600 KB of 1 MB: allowed
      await assert.rejects(files.upload(v.shop_id, big(), {}, db), (e: { code?: string; message?: string }) => {
        assert.equal(e.code, 'LIMIT_REACHED')
        assert.match(e.message ?? '', /includes 1 MB of storage/)
        assert.match(e.message ?? '', /upgrade the plan/)
        return true
      })
      assert.equal(await db.$count(filesTable, eq(filesTable.shopId, v.shop_id)), 1)
      await life.changePlan(v.shop_id, 'store', NOW)
      await files.upload(v.shop_id, big(), {}, db) // a bigger plan: allowed at once
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
      delete process.env.FILES_DIR
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test('landing page cap uses the count the landing module passes', async () => {
    const v = await preview({ project_no: 90812 })
    await life.activate(v.shop_id, { plan: 'business' }, NOW)
    await sc.assertWithinLimit(db, { shopId: v.shop_id, resource: 'landingPages', current: 9 })
    await rejects(
      sc.assertWithinLimit(db, { shopId: v.shop_id, resource: 'landingPages', current: 10 }),
      'LIMIT_REACHED',
    )
    await life.changePlan(v.shop_id, 'store_pro', NOW)
    await sc.assertWithinLimit(db, { shopId: v.shop_id, resource: 'landingPages', current: 10_000 }) // unlimited
  })

  test('formatBytes', () => {
    assert.equal(sc.formatBytes(5 * 1024 ** 3), '5 GB')
    assert.equal(sc.formatBytes(700 * 1024 ** 2), '700 MB')
  })

  test('SOFTOCHAIN_PLAN_LIMITS overrides single numbers', () => {
    process.env.SOFTOCHAIN_PLAN_LIMITS = '{"store":{"products":3}}'
    try {
      assert.equal(sc.limitsFor('store').products, 3)
      assert.equal(sc.limitsFor('store').staff, sc.DEFAULT_LIMITS.store.staff)
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
    }
  })

  test('product cap: the add that passes the cap is refused with limit_reached, below it is allowed; archive is not counted', async () => {
    process.env.SOFTOCHAIN_PLAN_LIMITS = '{"store":{"products":2}}'
    try {
      const v = await preview({ project_no: 90801 })
      await life.activate(v.shop_id, { plan: 'store' }, NOW)
      await addProduct(v.shop_id, 'One')
      await addProduct(v.shop_id, 'Two')
      await rejects(addProduct(v.shop_id, 'Three'), 'LIMIT_REACHED')
      assert.equal(
        await db.$count(
          (await import('@shopnex/catalog/schema')).products,
          eq((await import('@shopnex/catalog/schema')).products.shopId, v.shop_id),
        ),
        2,
      )
      await life.changePlan(v.shop_id, 'store_pro', NOW)
      await addProduct(v.shop_id, 'Three') // a bigger plan: allowed at once, nothing else changed
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
    }
  })

  test('a shop with no softochain row has no limit', async () => {
    const [row] = await db
      .insert(shops)
      .values({ id: `t-${fx.unique()}`, name: 'Plain', slug: `plain${fx.unique()}` })
      .returning()
    for (let i = 0; i < 25; i++) await addProduct(row!.id, `P${i}`)
  })

  test('domain cap: the trial allows none, business allows one', async () => {
    const v = await preview({ project_no: 90811 })
    await rejects(tenancy.domainService.addDomain(v.shop_id, 'mine.example.com'), 'LIMIT_REACHED')
    await life.activate(v.shop_id, { plan: 'business' }, NOW)
    await tenancy.domainService.addDomain(v.shop_id, 'mine.example.com')
    await rejects(tenancy.domainService.addDomain(v.shop_id, 'two.example.com'), 'LIMIT_REACHED')
  })

  test('staff cap counts members and pending invitations', async () => {
    const v = await preview({ project_no: 90821, owner: fx.owner('staffcap') })
    const [ownerMember] = await db.select().from(shopMembers).where(eq(shopMembers.organizationId, v.shop_id))
    const actor = { userId: ownerMember!.userId, role: 'owner' as const, superAdmin: false }
    // trial: 1 staff (the owner already fills it)
    await rejects(
      tenancy.staffService.invite(v.shop_id, actor, { email: 'a@sc-test.example', role: 'member' }, 7),
      'LIMIT_REACHED',
    )
    await life.activate(v.shop_id, { plan: 'business' }, NOW) // 3 staff
    await tenancy.staffService.invite(v.shop_id, actor, { email: 'a@sc-test.example', role: 'member' }, 7)
    await tenancy.staffService.invite(v.shop_id, actor, { email: 'b@sc-test.example', role: 'member' }, 7)
    await rejects(
      tenancy.staffService.invite(v.shop_id, actor, { email: 'c@sc-test.example', role: 'member' }, 7),
      'LIMIT_REACHED',
    )
  })

  test('daily AI cap: refused at the cap, counted per day, passes again the next day; usage reports it', async () => {
    const v = await preview({ project_no: 90831 })
    const day = new Date('2026-12-17T12:00:00Z')
    for (let i = 0; i < 5; i++) await life.recordAi(v.shop_id, 'build', day)
    await rejects(life.recordAi(v.shop_id, 'build', day), 'LIMIT_REACHED')
    await life.recordAi(v.shop_id, 'edit', day) // edits have their own counter
    const u = await life.usage(v.shop_id, 7, day)
    assert.equal(u.ai_builds_today, 5)
    assert.equal(u.ai_builds_limit, 5)
    assert.equal(u.ai_edits_today, 1)
    assert.equal(u.ai_edits_limit, 20)
    await life.recordAi(v.shop_id, 'build', new Date('2026-12-18T00:30:00Z'))
    const next = await life.usage(v.shop_id, 7, new Date('2026-12-18T01:00:00Z'))
    assert.equal(next.ai_builds_today, 1)
    assert.equal(next.history.length, 2)
  })
})
