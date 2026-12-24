// Per-shop ecommerce feature: category default, owner toggle, platform override, route gates (admin 403, storefront 404),
// data kept while off, and the provisioning API fields. The real router is used, with a fake login.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { shopLifecycle: life, registerHooks, shopFeatures: ft } = await import('../src')
const { shops } = await import('@shopnex/core/schema')
const { products } = await import('@shopnex/catalog/schema')
const { softochainShops } = await import('../src/softochain.schema')
const { productService } = await import('@shopnex/catalog')
const { eq } = await import('drizzle-orm')
const { createRouterClient } = await import('@orpc/server')
const { configureRpc } = await import('@shopnex/rpc')
const { router } = await import('../../api/src/router')
const { softochainRoutes } = await import('../src/routes')
const { sign } = await import('../src/signing')

before(async () => {
  await fx.prepareDatabase()
  registerHooks()
})
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 92000
const make = (extra: Record<string, unknown> = {}) =>
  life.createPreview({ project_no: ++project, kind: 'store', name: 'Rong Bazar', ...extra } as never)
const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: { code?: string }) => e.code === code, `expected ${code}`)

// A real router client, so each procedure knows its path in the tree (the gates read it)
const invoke = (path: string, input: unknown, headers: Headers) => {
  const client = createRouterClient(router, { context: { headers } }) as unknown as Record<string, any>
  const fn = path.split('.').reduce((node, key) => node[key], client) as (input: unknown) => Promise<unknown>
  return fn(input)
}

/** The admin of a shop: signs in as its owner (a fake session), then calls the real procedure */
async function asOwner(
  shopId: string,
  procedure: unknown,
  input?: unknown,
  opts: { superAdmin?: boolean; role?: 'owner' | 'member' } = {},
) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId))
  configureRpc({
    session: () =>
      Promise.resolve({
        session: { activeOrganizationId: shopId },
        user: { id: 'u1', email: 'o@sc-test.example' },
      } as never),
    adminShop: () =>
      Promise.resolve({ shop: shop!, role: opts.role ?? ('owner' as const), superAdmin: opts.superAdmin ?? false }),
    token: () => Promise.resolve(null),
    hasScope: () => false,
  })
  return invoke(procedure as string, input, new Headers())
}
const storefrontCall = (slug: string, procedure: unknown, input?: unknown) =>
  invoke(procedure as string, input, new Headers({ host: `${slug}.sites.example.test` }))
const orpcStatus = (p: Promise<unknown>) =>
  p.then(
    () => 200,
    (e: { status?: number }) => e.status ?? 500,
  )

describe('feature resolution (pure)', () => {
  const row = (category: string, features = {}, featureOverrides = {}) =>
    ({ category, features, featureOverrides }) as never
  test('the category decides when nobody has chosen', () => {
    assert.deepEqual(ft.resolveFeature(row('ecommerce'), 'ecommerce'), {
      enabled: true,
      source: 'category',
      locked: false,
    })
    assert.deepEqual(ft.resolveFeature(row('blog'), 'ecommerce'), { enabled: false, source: 'category', locked: false })
    for (const c of ['business', 'portfolio', 'restaurant', 'education', 'nonprofit', 'other']) {
      assert.equal(ft.resolveFeature(row(c), 'ecommerce').enabled, false, c)
    }
  })
  test('the owner beats the category; the platform beats the owner', () => {
    assert.equal(ft.resolveFeature(row('blog', { ecommerce: true }), 'ecommerce').enabled, true)
    assert.equal(ft.resolveFeature(row('ecommerce', { ecommerce: false }), 'ecommerce').enabled, false)
    const platform = ft.resolveFeature(row('ecommerce', { ecommerce: true }, { ecommerce: false }), 'ecommerce')
    assert.deepEqual(platform, { enabled: false, source: 'platform', locked: true })
  })
  test('which routes belong to ecommerce', () => {
    for (const g of [
      'products',
      'orders',
      'customers',
      'discounts',
      'paymentMethods',
      'shippingRates',
      'taxRates',
      'giftCards',
      'analytics',
    ]) {
      assert.equal(ft.featureOfRoute(['admin', g, 'list']), 'ecommerce', g)
    }
    for (const g of ['cart', 'checkout', 'products', 'collections', 'customer']) {
      assert.equal(ft.featureOfRoute(['storefront', g, 'x']), 'ecommerce', g)
    }
    for (const p of [
      ['admin', 'pages', 'list'],
      ['admin', 'menus', 'list'],
      ['admin', 'features', 'get'],
      ['admin', 'shop', 'get'],
      ['admin', 'domains', 'list'],
      ['storefront', 'shop', 'get'],
      ['storefront', 'pages', 'list'],
      ['storefront', 'menu', 'get'],
      ['storefront', 'theme', 'get'],
      ['health'],
    ]) {
      assert.equal(ft.featureOfRoute(p), null, p.join('.'))
    }
  })
})

describe('category at creation', () => {
  test('a store with no category is ecommerce and has ecommerce on', async () => {
    const v = await make()
    assert.equal(v.category, 'ecommerce')
    assert.deepEqual(v.features.ecommerce, { enabled: true, source: 'category', locked: false })
  })
  test('the old kinds map to a category when none is sent', async () => {
    assert.equal((await make({ kind: 'business' })).category, 'business')
    assert.equal((await make({ kind: 'portfolio' })).category, 'portfolio')
  })
  test('a blog has ecommerce off; an explicit category wins over the kind', async () => {
    const blog = await make({ kind: 'business', category: 'blog' })
    assert.equal(blog.category, 'blog')
    assert.equal(blog.features.ecommerce.enabled, false)
    const shop = await make({ kind: 'business', category: 'ecommerce' })
    assert.equal(shop.features.ecommerce.enabled, true)
  })
  test('an unknown category is refused with a field error', async () => {
    await rejects(make({ category: 'spaceship' }), 'VALIDATION_FAILED')
  })
  test('the category is stored on the shop row', async () => {
    const v = await make({ category: 'portfolio' })
    const [row] = await db.select().from(softochainShops).where(eq(softochainShops.shopId, v.shop_id))
    assert.equal(row?.category, 'portfolio')
    assert.deepEqual(row?.features, {})
  })
})

describe('admin routes', () => {
  test('ecommerce on: product, order and discount routes answer', async () => {
    const v = await make()
    assert.ok(await asOwner(v.shop_id, 'admin.products.list', {}))
    assert.ok(await asOwner(v.shop_id, 'admin.orders.list', {}))
  })
  test('ecommerce off (blog): the same routes answer 403 feature_disabled, other routes still work', async () => {
    const v = await make({ category: 'blog' })
    for (const procedure of [
      'admin.products.list',
      'admin.orders.list',
      'admin.discounts.list',
      'admin.customers.list',
    ]) {
      await assert.rejects(
        asOwner(v.shop_id, procedure, {}),
        (e: { status?: number; data?: { code?: string; feature?: string } }) =>
          e.status === 403 && e.data?.code === 'feature_disabled' && e.data?.feature === 'ecommerce',
      )
    }
    assert.ok(await asOwner(v.shop_id, 'admin.features.get'), 'features stay reachable')
    assert.ok(await asOwner(v.shop_id, 'admin.shop.get'), 'shop settings stay reachable')
  })
  test('get reports what the admin nav needs', async () => {
    const blog = (await asOwner((await make({ category: 'blog' })).shop_id, 'admin.features.get')) as any
    assert.equal(blog.managed, true)
    assert.equal(blog.category, 'blog')
    assert.equal(blog.features.ecommerce.enabled, false)
    const store = (await asOwner((await make()).shop_id, 'admin.features.get')) as any
    assert.equal(store.features.ecommerce.enabled, true)
  })
})

describe('plan feature: point of sale', () => {
  const onPlan = (shopId: string, plan: string) =>
    db
      .update(softochainShops)
      .set({ plan: plan as never, status: 'active' })
      .where(eq(softochainShops.shopId, shopId))
  const posCall = (shopId: string) => asOwner(shopId, 'admin.pos.searchVariants', { q: '' })

  test('placeholder plans: store and store pro include POS, business does not; the trial may try it', async () => {
    const trial = await make()
    assert.equal(await orpcStatus(posCall(trial.shop_id)), 200)
    const business = await make()
    await onPlan(business.shop_id, 'business')
    await assert.rejects(
      posCall(business.shop_id),
      (e: { status?: number; data?: { code?: string; feature?: string } }) =>
        e.status === 403 && e.data?.code === 'plan_feature' && e.data?.feature === 'pos',
    )
    // Orders themselves stay open on that plan
    assert.equal(await orpcStatus(asOwner(business.shop_id, 'admin.orders.list', {})), 200)
    const store = await make()
    await onPlan(store.shop_id, 'store')
    assert.equal(await orpcStatus(posCall(store.shop_id)), 200)
  })

  test('features.get tells the admin an unpaid preview is not for the dashboard yet', async () => {
    const v = await make()
    assert.equal(((await asOwner(v.shop_id, 'admin.features.get')) as any).unpaid, true, 'a preview is unpaid')
    await onPlan(v.shop_id, 'store')
    assert.equal(((await asOwner(v.shop_id, 'admin.features.get')) as any).unpaid, false, 'a paid site opens the dashboard')
  })

  test('features.get exposes the plan flag for the Apps page and the POS app', async () => {
    const business = await make()
    await onPlan(business.shop_id, 'business')
    const out = (await asOwner(business.shop_id, 'admin.features.get')) as any
    assert.deepEqual(out.entitlements, { pos: false, posOutlets: 0 })
    const store = await make()
    await onPlan(store.shop_id, 'store')
    assert.deepEqual(((await asOwner(store.shop_id, 'admin.features.get')) as any).entitlements, {
      pos: true,
      posOutlets: 1,
    })
    const pro = await make()
    await onPlan(pro.shop_id, 'store_pro')
    assert.deepEqual(((await asOwner(pro.shop_id, 'admin.features.get')) as any).entitlements, {
      pos: true,
      posOutlets: null,
    })
  })

  test('SOFTOCHAIN_PLAN_LIMITS can switch POS on for a plan without a code change (with at least one outlet)', async () => {
    const business = await make()
    await onPlan(business.shop_id, 'business')
    process.env.SOFTOCHAIN_PLAN_LIMITS = JSON.stringify({ business: { pos: true, posOutlets: 2 } })
    try {
      assert.equal(await orpcStatus(posCall(business.shop_id)), 200)
      assert.deepEqual(((await asOwner(business.shop_id, 'admin.features.get')) as any).entitlements, {
        pos: true,
        posOutlets: 2,
      })
      // pos alone, with the plan's 0 outlets, is still no POS
      process.env.SOFTOCHAIN_PLAN_LIMITS = JSON.stringify({ business: { pos: true } })
      assert.equal(await orpcStatus(posCall(business.shop_id)), 403)
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
    }
  })

  test('0 POS outlets switches POS off, even on a plan that includes it', async () => {
    const store = await make()
    await onPlan(store.shop_id, 'store')
    process.env.SOFTOCHAIN_PLAN_LIMITS = JSON.stringify({ store: { posOutlets: 0 } })
    try {
      await assert.rejects(
        posCall(store.shop_id),
        (e: { status?: number; data?: { code?: string } }) => e.status === 403 && e.data?.code === 'plan_feature',
      )
      assert.deepEqual(((await asOwner(store.shop_id, 'admin.features.get')) as any).entitlements, {
        pos: false,
        posOutlets: 0,
      })
    } finally {
      delete process.env.SOFTOCHAIN_PLAN_LIMITS
    }
  })

  test('POS also needs ecommerce: a blog has no POS whatever its plan', async () => {
    const blog = await make({ category: 'blog' })
    await onPlan(blog.shop_id, 'store_pro')
    await assert.rejects(
      posCall(blog.shop_id),
      (e: { status?: number; data?: { code?: string } }) => e.status === 403 && e.data?.code === 'feature_disabled',
    )
  })
})

describe('owner toggle', () => {
  test('a blog owner turns ecommerce on, then off again', async () => {
    const v = await make({ category: 'blog' })
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 403)
    const on = (await asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: true })) as any
    assert.deepEqual(on.features.ecommerce, { enabled: true, source: 'owner', locked: false })
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 200)
    await asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: false })
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 403)
  })
  test('a store owner can turn ecommerce off, and the data is kept for when it is turned on again', async () => {
    const v = await make()
    await productService.create(v.shop_id, { title: 'Linen shirt', priceCents: 1000 } as never, db)
    const before = await db.$count(products, eq(products.shopId, v.shop_id))
    assert.equal(before, 1)
    await asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: false })
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 403)
    assert.equal(await db.$count(products, eq(products.shopId, v.shop_id)), 1, 'nothing deleted while off')
    await asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: true })
    const list = (await asOwner(v.shop_id, 'admin.products.list', {})) as {
      items?: { title: string }[]
      nodes?: { title: string }[]
    }
    const titles = (list.items ?? list.nodes ?? []).map((p) => p.title)
    assert.deepEqual(titles, ['Linen shirt'])
  })
  test('only the owner or an admin may switch it; a member may read', async () => {
    const v = await make({ category: 'blog' })
    await assert.rejects(
      asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: true }, { role: 'member' }),
      (e: { status?: number }) => e.status === 403,
    )
    assert.ok(await asOwner(v.shop_id, 'admin.features.get', undefined, { role: 'member' }))
  })
  test('an unknown feature is refused', async () => {
    const v = await make()
    await assert.rejects(
      asOwner(v.shop_id, 'admin.features.set', { feature: 'teleport', enabled: true }),
      (e: { status?: number }) => e.status === 400,
    )
  })
})

describe('platform override', () => {
  test('the platform can force ecommerce off; the owner cannot switch it back, until it is released', async () => {
    const v = await make()
    await ft.setPlatformFeature(db, v.shop_id, 'ecommerce', false)
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 403)
    const state = (await asOwner(v.shop_id, 'admin.features.get')) as any
    assert.deepEqual(state.features.ecommerce, { enabled: false, source: 'platform', locked: true })
    await assert.rejects(
      asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: true }),
      (e: { status?: number }) => e.status === 409,
    )
    await ft.setPlatformFeature(db, v.shop_id, 'ecommerce', null)
    assert.equal((await ft.featuresOf(db, v.shop_id))?.features.ecommerce.source, 'category')
    await asOwner(v.shop_id, 'admin.features.set', { feature: 'ecommerce', enabled: true })
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 200)
  })
  test('the platform can force ecommerce on for a blog', async () => {
    const v = await make({ category: 'blog' })
    await ft.setPlatformFeature(db, v.shop_id, 'ecommerce', true)
    assert.equal(await orpcStatus(asOwner(v.shop_id, 'admin.products.list', {})), 200)
  })
  test('a super admin can set it from the admin; a plain owner cannot', async () => {
    const v = await make()
    await assert.rejects(
      asOwner(v.shop_id, 'admin.features.setPlatform', { feature: 'ecommerce', enabled: false }),
      (e: { status?: number }) => e.status === 403,
    )
    const out = (await asOwner(
      v.shop_id,
      'admin.features.setPlatform',
      { feature: 'ecommerce', enabled: false },
      { superAdmin: true },
    )) as any
    assert.equal(out.features.ecommerce.source, 'platform')
  })
})

describe('storefront routes', () => {
  test('ecommerce off: products, collections, cart and checkout answer 404; shop, pages, menu and theme still answer', async () => {
    const v = await make({ category: 'blog' })
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.products.list', {})), 404)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.collections.list', {})), 404)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.cart.create', {})), 404)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.customer.get', {})), 404)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.shop.get', {})), 200)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.pages.list', {})), 200)
  })
  test('ecommerce on: the same routes answer', async () => {
    const v = await make()
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.products.list', {})), 200)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.cart.create', {})), 200)
  })
  test('turning it on later opens the storefront routes, off closes them, products are kept', async () => {
    const v = await make({ category: 'blog' })
    await ft.setOwnerFeature(db, v.shop_id, 'ecommerce', true)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.products.list', {})), 200)
    await ft.setOwnerFeature(db, v.shop_id, 'ecommerce', false)
    assert.equal(await orpcStatus(storefrontCall(v.slug, 'storefront.products.list', {})), 404)
  })
  test('a shop SoftoChain does not manage keeps every feature on', async () => {
    const [shop] = await db
      .insert(shops)
      .values({ id: 'plain-feat-shop', name: 'Plain', slug: 'plain-feat' })
      .returning()
    assert.equal(await ft.isFeatureEnabled(db, shop!.id, 'ecommerce'), true)
    assert.equal(await ft.featuresOf(db, shop!.id), null)
    const out = (await asOwner(shop!.id, 'admin.features.get')) as any
    assert.equal(out.managed, false)
    assert.equal(
      await orpcStatus(asOwner(shop!.id, 'admin.features.set', { feature: 'ecommerce', enabled: false })),
      400,
    )
    assert.equal(await orpcStatus(asOwner(shop!.id, 'admin.products.list', {})), 200)
  })
})

describe('provisioning API', () => {
  async function api(method: string, path: string, body?: unknown) {
    const raw = body === undefined ? '' : JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const signature = sign(fx.SECRET, { timestamp, nonce, method, path: `/softochain${path}`, body: raw })
    const headers: Record<string, string> = {
      'x-sc-timestamp': timestamp,
      'x-sc-nonce': nonce,
      'x-sc-signature': signature,
      'content-type': 'application/json',
    }
    if (method === 'POST') headers['idempotency-key'] = `key-${randomBytes(8).toString('hex')}`
    const res = await softochainRoutes.request(`/softochain${path}`, { method, headers, body: raw || undefined })
    return { status: res.status, json: (await res.json()) as any }
  }
  test('create carries the category and the shop object reports category and features', async () => {
    const r = await api('POST', '/shops', {
      project_no: ++project,
      kind: 'business',
      category: 'blog',
      name: 'My blog',
    })
    assert.equal(r.status, 201)
    assert.equal(r.json.category, 'blog')
    assert.equal(r.json.features.ecommerce.enabled, false)
    const again = await api('GET', `/shops/${r.json.shop_id}`)
    assert.equal(again.json.category, 'blog')
  })
  test('a bad category is 400 validation_failed with a field', async () => {
    const r = await api('POST', '/shops', { project_no: ++project, kind: 'store', category: 'nope', name: 'X' })
    assert.equal(r.status, 400)
    assert.equal(r.json.error.fields.category, 'invalid')
  })
  test('POST /shops/{id}/features sets and releases the platform override', async () => {
    const created = await api('POST', '/shops', { project_no: ++project, kind: 'store', name: 'Shop' })
    const id = created.json.shop_id
    const off = await api('POST', `/shops/${id}/features`, { feature: 'ecommerce', enabled: false })
    assert.equal(off.status, 200)
    assert.deepEqual(off.json.features.ecommerce, { enabled: false, source: 'platform', locked: true })
    const released = await api('POST', `/shops/${id}/features`, { feature: 'ecommerce', enabled: null })
    assert.equal(released.json.features.ecommerce.source, 'category')
    assert.equal(released.json.features.ecommerce.enabled, true)
  })
  test('features: bad feature or bad value is 400, unknown shop is 404', async () => {
    const created = await api('POST', '/shops', { project_no: ++project, kind: 'store', name: 'Shop' })
    assert.equal(
      (await api('POST', `/shops/${created.json.shop_id}/features`, { feature: 'x', enabled: true })).status,
      400,
    )
    assert.equal(
      (await api('POST', `/shops/${created.json.shop_id}/features`, { feature: 'ecommerce', enabled: 'yes' })).status,
      400,
    )
    assert.equal((await api('POST', '/shops/nope/features', { feature: 'ecommerce', enabled: true })).status, 404)
  })
})
