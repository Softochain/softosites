// A4 SSO (including: does Better Auth accept the hand-built session cookie?) and A6 on-demand TLS decision.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { softochainRoutes } = await import('../src/routes')
const { makeSsoToken } = await import('../src/sso')
const life = (await import('../src')).shopLifecycle
const { auth } = await import('@shopnex/auth')
const { shopMembers } = await import('@shopnex/tenancy/schema')
const { shopDomains } = await import('@shopnex/tenancy/schema')
const { eq } = await import('drizzle-orm')
const { resolveStorefrontShop } = await import('@shopnex/tenancy')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 92000
const mkShop = async () => life.createPreview({ project_no: ++project, kind: 'store', name: 'Rong Bazar' })
const tokenFor = (shop_id: string, email: string, over: Record<string, unknown> = {}) => {
  const iat = Math.floor(Date.now() / 1000)
  return makeSsoToken(fx.SECRET, { shop_id, ref: `fb_client_${email.split('@')[0]}`, email, name: 'Rong', role: 'owner', iat, exp: iat + 60, jti: randomBytes(16).toString('hex'), ...over } as never)
}
const sso = (token: string, next?: string) =>
  softochainRoutes.request(`/sso/fossbilling?token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ''}`)

describe('A4 SSO', () => {
  test('a valid token redirects to /admin, sets a cookie Better Auth accepts, and makes the person owner', async () => {
    const shop = await mkShop()
    const email = `${fx.unique()}@sc-test.example`
    const res = await sso(tokenFor(shop.shop_id, email))
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/admin')
    const setCookie = res.headers.get('set-cookie')!
    assert.ok(setCookie.includes('HttpOnly'))
    const cookie = setCookie.split(';')[0]!
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    assert.ok(session, 'Better Auth rejected the cookie')
    assert.equal(session.user.email, email)
    assert.equal((session.session as any).activeOrganizationId, shop.shop_id)
    const members = await db.select().from(shopMembers).where(eq(shopMembers.organizationId, shop.shop_id))
    assert.equal(members.length, 1)
    assert.equal(members[0]!.role, 'owner')
  })
  test('a tampered cookie is not accepted', async () => {
    const shop = await mkShop()
    const res = await sso(tokenFor(shop.shop_id, `${fx.unique()}@sc-test.example`))
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    assert.equal(session, null)
  })
  test('the same token twice: second is the closed page (401)', async () => {
    const shop = await mkShop()
    const t = tokenFor(shop.shop_id, `${fx.unique()}@sc-test.example`)
    assert.equal((await sso(t)).status, 302)
    assert.equal((await sso(t)).status, 401)
  })
  test('expired, wrong-secret, wrong-lifetime, unknown-shop and garbage tokens are refused', async () => {
    const shop = await mkShop()
    const email = `${fx.unique()}@sc-test.example`
    const old = Math.floor(Date.now() / 1000) - 600
    assert.equal((await sso(tokenFor(shop.shop_id, email, { iat: old, exp: old + 60 }))).status, 401)
    assert.equal((await sso(tokenFor(shop.shop_id, email, { exp: Math.floor(Date.now() / 1000) + 3600 }))).status, 401)
    assert.equal((await sso(tokenFor('shp_nope', email))).status, 401)
    assert.equal((await sso('garbage')).status, 401)
    const forged = makeSsoToken('z'.repeat(30), { shop_id: shop.shop_id, email, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60, jti: randomBytes(16).toString('hex') })
    assert.equal((await sso(forged)).status, 401)
  })
  test('next is honoured for /admin and the shop builder, never for other places', async () => {
    const shop = await mkShop()
    const email = `${fx.unique()}@sc-test.example`
    const mk = () => tokenFor(shop.shop_id, email)
    assert.equal((await sso(mk(), '/admin/products')).headers.get('location'), '/admin/products')
    assert.equal((await sso(mk(), `/builder/${shop.slug}`)).headers.get('location'), `/builder/${shop.slug}`)
    assert.equal((await sso(mk(), 'https://evil.example')).headers.get('location'), '/admin')
    assert.equal((await sso(mk(), '//evil.example')).headers.get('location'), '/admin')
  })
})

describe('A6 TLS ask', () => {
  const ask = (domain: string, token?: string) => softochainRoutes.request(`/tls/allowed?domain=${encodeURIComponent(domain)}${token ? `&token=${token}` : ''}`)
  test('the app host, a live shop subdomain and a verified custom domain are allowed', async () => {
    const shop = await mkShop()
    assert.equal((await ask('app.example.test')).status, 200)
    assert.equal((await ask(`${shop.slug}.sites.example.test`)).status, 200)
    await db.insert(shopDomains).values({ id: crypto.randomUUID(), shopId: shop.shop_id, domain: 'verified.example.com', verificationToken: 'tok', verifiedAt: new Date() } as never)
    assert.equal((await ask('verified.example.com')).status, 200)
    assert.equal((await ask('Verified.Example.com:443')).status, 200)
    assert.equal((await ask('verified.example.com.')).status, 200)
  })
  test('unknown, unverified, root, deeper and malformed hosts are refused', async () => {
    const shop = await mkShop()
    await db.insert(shopDomains).values({ id: crypto.randomUUID(), shopId: shop.shop_id, domain: 'pending.example.com', verificationToken: 'tok2' } as never)
    for (const h of ['nobody.sites.example.test', 'pending.example.com', 'random.org', 'sites.example.test', `a.${shop.slug}.sites.example.test`, 'bad host!', '']) {
      assert.equal((await ask(h)).status, h === 'bad host!' || h === '' ? 404 : 404, h)
    }
  })
  test('a terminated shop is no longer allowed', async () => {
    const shop = await mkShop()
    await life.activate(shop.shop_id, { plan: 'business', order_id: 9 } as never)
    await life.terminate(shop.shop_id)
    assert.equal((await ask(`${shop.slug}.sites.example.test`)).status, 404)
  })
  test('with TLS_ASK_TOKEN set a missing or wrong token is 401', async () => {
    process.env.TLS_ASK_TOKEN = 's3cret-token'
    try {
      assert.equal((await ask('app.example.test')).status, 401)
      assert.equal((await ask('app.example.test', 'nope')).status, 401)
      assert.equal((await ask('app.example.test', 's3cret-token')).status, 200)
    } finally {
      delete process.env.TLS_ASK_TOKEN
    }
  })
})

describe('host sync list (nginx)', () => {
  const list = (token?: string) => softochainRoutes.request(`/tls/domains${token ? `?token=${token}` : ''}`)
  const addDomain = (shopId: string, domain: string, verified = true) =>
    db.insert(shopDomains).values({ id: crypto.randomUUID(), shopId, domain, verificationToken: 't', verifiedAt: verified ? new Date() : null } as never)
  test('503 without a configured token, 401 with a wrong one', async () => {
    delete process.env.TLS_ASK_TOKEN
    assert.equal((await list('x')).status, 503)
    process.env.TLS_ASK_TOKEN = 'sync-secret'
    try {
      assert.equal((await list()).status, 401)
      assert.equal((await list('nope')).status, 401)
    } finally {
      delete process.env.TLS_ASK_TOKEN
    }
  })
  test('lists verified domains of live and suspended shops, not pending ones or deleted shops', async () => {
    const live = await mkShop()
    const susp = await mkShop()
    const gone = await mkShop()
    await life.activate(live.shop_id, { plan: 'business', order_id: 1 } as never)
    await life.activate(susp.shop_id, { plan: 'business', order_id: 2 } as never)
    await life.suspend(susp.shop_id)
    await life.activate(gone.shop_id, { plan: 'business', order_id: 3 } as never)
    await addDomain(live.shop_id, 'live.example.com')
    await addDomain(susp.shop_id, 'susp.example.com')
    await addDomain(gone.shop_id, 'gone.example.com')
    await addDomain(live.shop_id, 'pending.example.com', false)
    await life.terminate(gone.shop_id)
    process.env.TLS_ASK_TOKEN = 'sync-secret'
    try {
      const res = await list('sync-secret')
      assert.equal(res.status, 200)
      const body = (await res.json()) as { domains: { domain: string; status: string }[] }
      assert.deepEqual(body.domains.map((d) => [d.domain, d.status]), [['live.example.com', 'live'], ['susp.example.com', 'suspended']])
    } finally {
      delete process.env.TLS_ASK_TOKEN
    }
  })
})

describe('custom host resolves the shop (nginx keeps the Host header)', () => {
  test('verified custom domain -> its shop; pending, unknown, suspended handled; x-forwarded-host (set by nginx) works too', async () => {
    const shop = await mkShop()
    await life.activate(shop.shop_id, { plan: 'business', order_id: 7 } as never)
    await db.insert(shopDomains).values({ id: crypto.randomUUID(), shopId: shop.shop_id, domain: 'mine.example.com', verificationToken: 't', verifiedAt: new Date() } as never)
    await db.insert(shopDomains).values({ id: crypto.randomUUID(), shopId: shop.shop_id, domain: 'later.example.com', verificationToken: 't2' } as never)
    const r = await resolveStorefrontShop(new Headers({ host: 'Mine.Example.com:443' }))
    assert.equal(r.ok && r.shop.id, shop.shop_id)
    const viaProxy = await resolveStorefrontShop(new Headers({ host: '127.0.0.1:4321', 'x-forwarded-host': 'mine.example.com' }))
    assert.equal(viaProxy.ok && viaProxy.shop.id, shop.shop_id)
    assert.deepEqual(await resolveStorefrontShop(new Headers({ host: 'later.example.com' })), { ok: false, reason: 'shop_not_found' })
    assert.deepEqual(await resolveStorefrontShop(new Headers({ host: 'nobody.example.com' })), { ok: false, reason: 'shop_not_found' })
    await life.suspend(shop.shop_id)
    assert.deepEqual(await resolveStorefrontShop(new Headers({ host: 'mine.example.com' })), { ok: false, reason: 'shop_suspended' })
  })
})
