// M7: the sweeper purges unpaid previews after their grace period and terminated shops with their uploaded files, prunes
// old usage / nonce / SSO / idempotency rows, and runs in one process at a time.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

process.env.FILES_DIR = mkdtempSync(path.join(tmpdir(), 'sc-sweep-'))
const { db } = fx
const { shopLifecycle: life } = await import('../src')
const { runSweep } = await import('../src/sweeper')
const { shops } = await import('@shopnex/core/schema')
const { softochainUsage, softochainNonces, softochainSsoTokens, softochainIdempotency, softochainShops } = await import('../src/softochain.schema')
const { fileService } = await import('@shopnex/files')
const { tryWithAdvisoryLock } = await import('@shopnex/db')
const { eq } = await import('drizzle-orm')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

const NOW = new Date('2026-12-17T10:00:00Z')
const DAY = 86_400_000
const at = (days: number) => new Date(NOW.getTime() + days * DAY)
let project = 95000
const preview = () => life.createPreview({ project_no: ++project, kind: 'store', name: 'Sweep test' }, NOW)
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const upload = async (shopId: string) => fileService.upload(shopId, new File([PNG], 'a.png'), {}, db)
const exists = async (shopId: string) => (await db.$count(shops, eq(shops.id, shopId))) === 1
const localFile = (key: string) => path.join(process.env.FILES_DIR!, key)

describe('M7 sweeper', () => {
  test('an unpaid preview is purged 14 days after its trial ended, with its files; younger ones and paid shops stay', async () => {
    const old = await preview()
    const young = await preview()
    const paid = await preview()
    await life.activate(paid.shop_id, { plan: 'store' }, NOW)
    const file = await upload(old.shop_id)
    const keep = await upload(young.shop_id)
    assert.ok(existsSync(localFile(file.key)))

    // The trial ends after 24 h: day 10 is inside the grace period, so only `expired` is written
    let r = await runSweep(at(10))
    assert.equal(r.expired, 2)
    assert.equal(r.previewsPurged, 0)
    assert.ok(await exists(old.shop_id))

    // Move the young one's trial forward so only the old one is past 1 + 14 days on day 15.5
    await db.update(softochainShops).set({ trialEndsAt: at(5) }).where(eq(softochainShops.shopId, young.shop_id))
    r = await runSweep(at(15.5))
    assert.equal(r.skipped, false)
    assert.equal(r.previewsPurged, 1)
    assert.equal(r.filesFailed, 0)
    assert.equal(await exists(old.shop_id), false)
    assert.equal(existsSync(localFile(file.key)), false, 'the uploaded file is deleted with the shop')
    assert.equal(existsSync(path.join(process.env.FILES_DIR!, old.shop_id)), false)
    assert.ok(await exists(young.shop_id))
    assert.ok(existsSync(localFile(keep.key)))
    assert.ok(await exists(paid.shop_id))
  })

  test('SOFTOCHAIN_PREVIEW_PURGE_DAYS changes the grace period', async () => {
    const v = await preview()
    await runSweep(at(2))
    process.env.SOFTOCHAIN_PREVIEW_PURGE_DAYS = '30'
    try {
      assert.equal((await runSweep(at(20))).previewsPurged, 0)
      assert.equal((await runSweep(at(32))).previewsPurged, 1)
      assert.equal(await exists(v.shop_id), false)
    } finally {
      delete process.env.SOFTOCHAIN_PREVIEW_PURGE_DAYS
    }
  })

  test('a terminated shop is purged after 30 days together with its files', async () => {
    const v = await preview()
    await life.activate(v.shop_id, { plan: 'store' }, NOW)
    const file = await upload(v.shop_id)
    await life.terminate(v.shop_id, NOW)
    assert.equal((await runSweep(at(29))).purged, 0)
    assert.ok(existsSync(localFile(file.key)))
    assert.equal((await runSweep(at(31))).purged, 1)
    assert.equal(existsSync(localFile(file.key)), false)
  })

  test('deleting a preview removes its files too', async () => {
    const v = await preview()
    const file = await upload(v.shop_id)
    await life.deletePreview(v.shop_id, NOW)
    assert.equal(existsSync(localFile(file.key)), false)
  })

  test('old usage days and expired nonces, SSO tokens and idempotency rows are pruned', async () => {
    const v = await preview()
    await life.activate(v.shop_id, { plan: 'store' }, NOW)
    await db.insert(softochainUsage).values([
      { shopId: v.shop_id, day: '2025-01-01', aiEdits: 1 },
      { shopId: v.shop_id, day: '2026-12-01', aiEdits: 2 },
    ])
    const tag = fx.unique()
    await db.insert(softochainNonces).values([
      { nonce: `old-${tag}`, expiresAt: at(-1) },
      { nonce: `new-${tag}`, expiresAt: at(1) },
    ])
    await db.insert(softochainSsoTokens).values([
      { jti: `old-${tag}`, expiresAt: at(-1) },
      { jti: `new-${tag}`, expiresAt: at(1) },
    ])
    await db.insert(softochainIdempotency).values([
      { key: `old-${tag}`, requestHash: 'h', status: 200, body: '{}', createdAt: at(-2) },
      { key: `new-${tag}`, requestHash: 'h', status: 200, body: '{}', createdAt: NOW },
    ])
    const r = await runSweep(NOW)
    assert.ok(r.usagePruned >= 1)
    const days = (await db.select().from(softochainUsage).where(eq(softochainUsage.shopId, v.shop_id))).map((u) => u.day)
    assert.deepEqual(days, ['2026-12-01'])
    assert.equal(await db.$count(softochainNonces, eq(softochainNonces.nonce, `old-${tag}`)), 0)
    assert.equal(await db.$count(softochainNonces, eq(softochainNonces.nonce, `new-${tag}`)), 1)
    assert.equal(await db.$count(softochainSsoTokens, eq(softochainSsoTokens.jti, `old-${tag}`)), 0)
    assert.equal(await db.$count(softochainSsoTokens, eq(softochainSsoTokens.jti, `new-${tag}`)), 1)
    assert.equal(await db.$count(softochainIdempotency, eq(softochainIdempotency.key, `old-${tag}`)), 0)
    assert.equal(await db.$count(softochainIdempotency, eq(softochainIdempotency.key, `new-${tag}`)), 1)
    await db.delete(softochainNonces).where(eq(softochainNonces.nonce, `new-${tag}`))
    await db.delete(softochainSsoTokens).where(eq(softochainSsoTokens.jti, `new-${tag}`))
    await db.delete(softochainIdempotency).where(eq(softochainIdempotency.key, `new-${tag}`))
  })

  test('only one sweep runs at a time: a second one while the lock is held is skipped', async () => {
    const v = await preview()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const holder = tryWithAdvisoryLock(0x5c5eeb01, () => held)
    const r = await runSweep(at(20))
    assert.equal(r.skipped, true)
    assert.ok(await exists(v.shop_id), 'a skipped sweep changes nothing')
    release()
    assert.equal((await holder).ran, true)
    assert.equal((await runSweep(at(20))).previewsPurged, 1)
  })
})
