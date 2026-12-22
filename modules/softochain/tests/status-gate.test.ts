// H4: a suspended shop and an ended preview are read-only in the admin and the token API (AI refused), a deleted shop is
// refused everywhere, a super admin always gets in, and terminating a shop revokes its API tokens and staff sessions.
// The real router is used, with a fake login (as in features.test.ts).
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { shopLifecycle: life, registerHooks, shopStatusGate: sg } = await import('../src')
const { shops, apiTokens, user } = await import('@shopnex/core/schema')
const { session } = await import('@shopnex/auth/schema')
const { softochainShops } = await import('../src/softochain.schema')
const { eq } = await import('drizzle-orm')
const { createRouterClient } = await import('@orpc/server')
const { configureRpc } = await import('@shopnex/rpc')
const { router } = await import('../../api/src/router')

before(async () => {
  await fx.prepareDatabase()
  registerHooks()
})
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 93000
const make = () => life.createPreview({ project_no: ++project, kind: 'store', name: 'Rong Status', category: 'blog' } as never)

const invoke = (path: string, input: unknown, headers: Headers) => {
  const client = createRouterClient(router, { context: { headers } }) as unknown as Record<string, any>
  const fn = path.split('.').reduce((node, key) => node[key], client) as (input: unknown) => Promise<unknown>
  return fn(input)
}

async function asStaff(shopId: string, procedure: string, input?: unknown, superAdmin = false) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId))
  configureRpc({
    session: () => Promise.resolve({ session: { activeOrganizationId: shopId }, user: { id: 'u1', email: 'o@sc-test.example' } } as never),
    adminShop: () => Promise.resolve({ shop: shop!, role: 'owner' as const, superAdmin }),
    token: () => Promise.resolve(null),
    hasScope: () => true,
  })
  return invoke(procedure, input, new Headers())
}

async function asToken(shopId: string, procedure: string, input?: unknown) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId))
  configureRpc({
    session: () => Promise.resolve(null),
    adminShop: () => Promise.resolve(null),
    token: () => Promise.resolve({ shop: shop!, token: { id: 't1', shopId, scopes: ['read_products'], appId: null } as never }),
    hasScope: () => true,
  })
  return invoke(procedure, input, new Headers({ authorization: 'Bearer sk_test' }))
}

const refusedWith = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: { status?: number; data?: { code?: string }; message?: string }) => {
    assert.equal(e.status, 403, `status for ${code}: ${e.message}`)
    assert.equal(e.data?.code, code)
    return true
  })

const setEcommerce = { feature: 'ecommerce', enabled: true }

describe('decide (pure)', () => {
  const get = { path: ['admin', 'pages', 'list'], method: 'GET' }
  const put = { path: ['admin', 'pages', 'update'], method: 'PUT' }
  test('good standing and non-admin routes always pass', () => {
    assert.deepEqual(sg.decide(null, put), { allow: true })
    assert.deepEqual(sg.decide('shop_deleted', { path: ['storefront', 'shop', 'get'], method: 'GET' }), { allow: true })
  })
  test('suspended and expired: reads pass, writes and AI are refused, method-less routes count as writes', () => {
    for (const code of ['shop_suspended', 'shop_expired'] as const) {
      assert.equal(sg.decide(code, get).allow, true)
      assert.equal(sg.decide(code, { path: ['admin', 'shop', 'get'], method: 'head' }).allow, true)
      assert.deepEqual(sg.decide(code, put), { allow: false, code })
      assert.deepEqual(sg.decide(code, { path: ['admin', 'pages', 'x'] }), { allow: false, code })
      assert.deepEqual(sg.decide(code, { path: ['admin', 'ai', 'capabilities'], method: 'GET' }), { allow: false, code })
      assert.deepEqual(sg.decide(code, { path: ['admin', 'aiApp', 'configure'], method: 'POST' }), { allow: false, code })
      assert.equal(sg.decide(code, { path: ['admin', 'billing', 'renew'], method: 'POST' }).allow, true)
      assert.equal(sg.decide(code, { path: ['admin', 'export', 'start'], method: 'POST' }).allow, true)
    }
  })
  test('deleted: everything is refused, billing and export included; a super admin always passes', () => {
    for (const info of [get, put, { path: ['admin', 'billing', 'renew'], method: 'POST' }, { path: ['admin', 'export', 'x'], method: 'GET' }]) {
      assert.deepEqual(sg.decide('shop_deleted', info), { allow: false, code: 'shop_deleted' })
      assert.deepEqual(sg.decide('shop_deleted', { ...info, superAdmin: true }), { allow: true })
    }
  })
})

describe('H4 status gate on the real router', () => {
  test('a shop in good standing (trial) reads and writes', async () => {
    const v = await make()
    assert.ok(await asStaff(v.shop_id, 'admin.features.get'))
    assert.ok(await asStaff(v.shop_id, 'admin.features.set', setEcommerce))
    assert.ok(await asStaff(v.shop_id, 'admin.ai.capabilities'))
    const out = (await asStaff(v.shop_id, 'admin.features.get')) as { standing: unknown }
    assert.equal(out.standing, null)
  })

  test('suspended: staff and tokens can read, not write or use AI; the admin sees why', async () => {
    const v = await make()
    await life.suspend(v.shop_id)
    assert.ok(await asStaff(v.shop_id, 'admin.shop.get'), 'reads still work')
    const out = (await asStaff(v.shop_id, 'admin.features.get')) as { standing: { code: string; readOnly: boolean; message: string; billingUrl: string } }
    assert.equal(out.standing.code, 'shop_suspended')
    assert.equal(out.standing.readOnly, true)
    assert.match(out.standing.message, /suspended/)
    assert.equal(out.standing.billingUrl, 'https://billing.softochain.com')
    await refusedWith(asStaff(v.shop_id, 'admin.features.set', setEcommerce), 'shop_suspended')
    await refusedWith(asStaff(v.shop_id, 'admin.ai.capabilities'), 'shop_suspended')
    await refusedWith(asStaff(v.shop_id, 'admin.ai.run', { capability: 'x', input: {} }), 'shop_suspended')
    assert.ok(await asToken(v.shop_id, 'admin.features.get'), 'token reads still work')
    await refusedWith(asToken(v.shop_id, 'admin.ai.capabilities'), 'shop_suspended')
    // Back in good standing: writes work again
    await life.unsuspend(v.shop_id)
    assert.ok(await asStaff(v.shop_id, 'admin.features.set', setEcommerce))
  })

  test('a preview whose trial ended is read-only even before the sweeper marks it', async () => {
    const v = await make()
    await db.update(softochainShops).set({ trialEndsAt: new Date(Date.now() - 60_000) }).where(eq(softochainShops.shopId, v.shop_id))
    assert.ok(await asStaff(v.shop_id, 'admin.shop.get'))
    await refusedWith(asStaff(v.shop_id, 'admin.features.set', setEcommerce), 'shop_expired')
    await refusedWith(asStaff(v.shop_id, 'admin.ai.capabilities'), 'shop_expired')
  })

  test('deleted: every admin and token route is refused; a super admin still gets in', async () => {
    const v = await make()
    await life.terminate(v.shop_id)
    await refusedWith(asStaff(v.shop_id, 'admin.shop.get'), 'shop_deleted')
    await refusedWith(asStaff(v.shop_id, 'admin.features.get'), 'shop_deleted')
    await refusedWith(asStaff(v.shop_id, 'admin.features.set', setEcommerce), 'shop_deleted')
    await refusedWith(asToken(v.shop_id, 'admin.features.get'), 'shop_deleted')
    assert.ok(await asStaff(v.shop_id, 'admin.shop.get', undefined, true), 'super admin reads')
    assert.ok(await asStaff(v.shop_id, 'admin.features.set', setEcommerce, true), 'super admin writes')
  })

  test('terminate revokes the shop API tokens and ends staff sessions working in it, and only those', async () => {
    const v = await make()
    const other = await make()
    const uid = `u-${fx.unique()}`
    await db.insert(user).values({ id: uid, name: 'Owner', email: `${uid}@sc-test.example` } as never)
    const sess = (id: string, shopId: string) => ({ id, token: `tok-${id}`, userId: uid, activeOrganizationId: shopId, expiresAt: new Date(Date.now() + 86_400_000) })
    await db.insert(session).values([sess(`s1-${uid}`, v.shop_id), sess(`s2-${uid}`, other.shop_id)])
    const tok = (shopId: string, h: string) => ({ shopId, name: 'ci', scopes: ['read_products'], tokenHash: `hash-${h}-${uid}`, tokenPrefix: 'sk_test' })
    await db.insert(apiTokens).values([tok(v.shop_id, 'a'), tok(v.shop_id, 'b'), tok(other.shop_id, 'c')] as never)

    await life.terminate(v.shop_id)

    const mine = await db.select().from(apiTokens).where(eq(apiTokens.shopId, v.shop_id))
    assert.equal(mine.length, 2)
    assert.ok(mine.every((t) => t.revokedAt), 'both tokens of the terminated shop are revoked')
    const theirs = await db.select().from(apiTokens).where(eq(apiTokens.shopId, other.shop_id))
    assert.equal(theirs[0]!.revokedAt, null, 'another shop keeps its token')
    const left = await db.select().from(session).where(eq(session.userId, uid))
    assert.deepEqual(left.map((s) => s.activeOrganizationId), [other.shop_id], 'only the session in the terminated shop ends')
    // Terminating again is a no-op
    await life.terminate(v.shop_id)
  })
})
