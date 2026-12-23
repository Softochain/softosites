import { after, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { LandingDocument } from '../src/landing.contract'
import * as fx from './fixtures'

const { db, landing, landingOrders, orders, eq, SHOP, OTHER_SHOP } = fx
const { landingService, landingOrderService, renderLandingPage } = landing
const { landingRoutes } = await import('../src/routes')
const refused = (code: string) => (e: unknown) => (e as { code?: string }).code === code

before(async () => {
  await fx.prepareDatabase()
  await fx.storefront()
})
after(fx.cleanup)

const RETURN = { visitorIp: '127.0.0.1', returnUrl: (t: string) => `http://localhost:4321/checkout/${t}` }

describe('pages', () => {
  beforeEach(fx.cleanup)

  test('from a template: sections written for the product, a free slug, a draft that is noindex', async () => {
    const p = await fx.product({ title: 'Eid Panjabi' })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: p.id }] }, db)
    assert.equal(page.slug, 'eid-panjabi')
    assert.equal(page.status, 'draft')
    assert.equal(page.noindex, true)
    const hero = (page.document as { sections: { type: string; headline?: string }[] }).sections[0]!
    assert.equal(hero.type, 'hero')
    assert.equal(hero.headline, 'Eid Panjabi')
    const again = await landingService.createFromTemplate(SHOP, { template: 'single-offer', products: [{ productId: p.id }] }, db)
    assert.equal(again.slug, 'eid-panjabi-2')
  })

  test('the template decides how many products a page takes', async () => {
    const a = await fx.product({ title: 'A' })
    const b = await fx.product({ title: 'B' })
    await assert.rejects(
      landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: a.id }, { productId: b.id }] }, db),
      refused('PRODUCT_COUNT'),
    )
    await assert.rejects(
      landingService.createFromTemplate(SHOP, { template: 'bundle', products: [{ productId: a.id }] }, db),
      refused('PRODUCT_COUNT'),
    )
    await assert.rejects(
      landingService.createFromTemplate(SHOP, { template: 'bundle', products: [{ productId: a.id }, { productId: a.id }] }, db),
      refused('PRODUCT_COUNT'),
    )
    await assert.rejects(
      landingService.createFromTemplate(SHOP, { template: 'nope', products: [{ productId: a.id }] }, db),
      refused('TEMPLATE_NOT_FOUND'),
    )
    const combo = await landingService.createFromTemplate(
      SHOP,
      { template: 'bundle', products: [{ productId: a.id }, { productId: b.id }], title: 'Combo' },
      db,
    )
    assert.equal(combo.products.length, 2)
    // A combo leads with its own name, not the first product's
    const hero = (combo.document as { sections: { type: string; headline?: string }[] }).sections.find((x) => x.type === 'hero')
    assert.equal(hero?.headline, 'Combo')
  })

  test("another shop's products and pages are out of reach", async () => {
    await fx.otherShop()
    const theirs = await fx.product({ title: 'Theirs' }, OTHER_SHOP)
    await assert.rejects(
      landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: theirs.id }] }, db),
      refused('PRODUCT_NOT_FOUND'),
    )
    const mine = await fx.product()
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: mine.id }] }, db)
    assert.equal(await landingService.getById(OTHER_SHOP, page.id, db), null)
    await assert.rejects(landingService.update(OTHER_SHOP, page.id, { title: 'x' }, db), refused('PAGE_NOT_FOUND'))
    await assert.rejects(landingService.remove(OTHER_SHOP, page.id, db), refused('PAGE_NOT_FOUND'))
  })

  test('update: publish, slug clash, bad document; duplicate is a draft at a new slug; delete', async () => {
    const p = await fx.product({ title: 'Watch' })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: p.id }] }, db)
    const other = await landingService.createFromTemplate(SHOP, { template: 'single-offer', products: [{ productId: p.id }] }, db)
    const live = await landingService.update(SHOP, page.id, { published: true, noindex: false, seo: { title: 'Buy' } }, db)
    assert.equal(live.status, 'published')
    assert.ok(live.publishedAt)
    assert.equal(live.seoTitle, 'Buy')
    assert.ok(await landingService.getPublishedBySlug(SHOP, page.slug, db))
    assert.equal(await landingService.getPublishedBySlug(SHOP, other.slug, db), null)
    await assert.rejects(landingService.update(SHOP, page.id, { slug: other.slug }, db), refused('SLUG_TAKEN'))
    const doc = live.document as { sections: { id: string }[] }
    await assert.rejects(
      landingService.update(SHOP, page.id, { document: { ...doc, sections: [doc.sections[0], doc.sections[0]] } as never }, db),
      refused('INVALID_DOCUMENT'),
    )
    const copy = await landingService.duplicate(SHOP, page.id, db)
    assert.equal(copy.status, 'draft')
    assert.notEqual(copy.slug, page.slug)
    assert.deepEqual(copy.document, live.document)
    await landingService.remove(SHOP, copy.id, db)
    assert.equal(await landingService.getById(SHOP, copy.id, db), null)
  })

  test('view: live product data, only active products unless previewing', async () => {
    const p = await fx.product({
      title: 'Shirt',
      options: undefined,
    })
    const draft = await fx.product({ title: 'Hidden', status: 'draft' })
    const page = await landingService.createFromTemplate(
      SHOP,
      { template: 'catalog', products: [{ productId: p.id, highlight: 'Best seller' }, { productId: draft.id }] },
      db,
    )
    const view = await landingService.buildView(page, db)
    assert.deepEqual(view.products.map((x) => x.title), ['Shirt'])
    assert.equal(view.products[0]!.highlight, 'Best seller')
    assert.equal(view.products[0]!.priceCents, 125000)
    const preview = await landingService.buildView(page, db, { preview: true })
    assert.equal(preview.products.length, 2)
  })
})

describe('orders', () => {
  beforeEach(fx.cleanup)

  async function livePage(template = 'single-long', count = 1) {
    const made = []
    for (let i = 0; i < count; i++) made.push(await fx.product({ title: `Item ${String(i + 1)}`, priceCents: 50000 * (i + 1) }))
    const page = await landingService.createFromTemplate(SHOP, { template, products: made.map((p) => ({ productId: p.id })) }, db)
    const live = await landingService.update(SHOP, page.id, { published: true }, db)
    const view = await landingService.buildView(live, db)
    return { page: live, view, products: made }
  }

  test('a BD phone order becomes a real order, linked to the page with its attribution', async () => {
    const { channelId } = await fx.storefront()
    const rate = await fx.shippingRate()
    const cod = await fx.manualMethod()
    const { page, view } = await livePage()
    const variantId = view.products[0]!.defaultVariantId!
    const placed = await landingOrderService.place(
      page,
      channelId,
      fx.buyer(variantId, { phone: '+880 1712-345678', shippingRateId: rate.id, paymentMethodId: cod.id, lines: [{ variantId, quantity: 2 }] }),
      RETURN,
      db,
    )
    assert.ok(placed.orderId)
    assert.equal(placed.paymentUrl, null)
    assert.equal(placed.totalCents, 2 * 50000 + 6000)
    assert.equal(placed.items[0]!.quantity, 2)
    const [order] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.equal(order!.email, 'p01712345678@phone.invalid')
    assert.match(order!.note ?? '', /Landing page: \/lp\//)
    assert.match(order!.note ?? '', /Campaign: eid-sale/)
    const [link] = await db.select().from(landingOrders).where(eq(landingOrders.orderId, placed.orderId))
    assert.equal(link!.landingPageId, page.id)
    assert.equal(link!.eventId, placed.eventId)
    assert.deepEqual(link!.attribution, { utmSource: 'facebook', utmCampaign: 'eid-sale', fbclid: 'IwAR-demo' })
    const [row] = await landingService.list(SHOP, db)
    assert.equal(row!.orders, 1)
    assert.equal(row!.revenueCents, placed.totalCents)
    assert.equal((await landingService.orders(SHOP, page.id, db)).length, 1)
  })

  test('a retried submit with the same event id returns the first order instead of placing another', async () => {
    const { channelId } = await fx.storefront()
    const { page, view } = await livePage()
    const variantId = view.products[0]!.defaultVariantId!
    const input = fx.buyer(variantId, { eventId: 'evt-retry-demo' })
    const first = await landingOrderService.place(page, channelId, input, RETURN, db)
    const again = await landingOrderService.place(page, channelId, input, RETURN, db)
    assert.equal(again.orderId, first.orderId)
    assert.equal(again.orderNumber, first.orderNumber)
    assert.equal(again.items[0]!.variantId, variantId)
    assert.equal((await landingService.orders(SHOP, page.id, db)).length, 1)
    // A new submit (new event id) of the same items by the same phone minutes later is the checkout's duplicate
    // guard (SoftoChain WS-4), not a retry: refused with the first order's number
    await assert.rejects(
      landingOrderService.place(page, channelId, fx.buyer(variantId, { eventId: 'evt-other-demo' }), RETURN, db),
      (error: { code?: string; data?: { orderNumber?: number } }) =>
        error.code === 'DUPLICATE_ORDER' && error.data?.orderNumber === first.orderNumber,
    )
    // Another buyer with their own event id gets their own order
    const other = await landingOrderService.place(
      page,
      channelId,
      fx.buyer(variantId, { eventId: 'evt-other-buyer', phone: '+880 1898-765432' }),
      RETURN,
      db,
    )
    assert.notEqual(other.orderId, first.orderId)
  })

  test('refuses a bad phone, a variant not on the page, and a combo missing a product', async () => {
    const { channelId } = await fx.storefront()
    const { page, view } = await livePage()
    const variantId = view.products[0]!.defaultVariantId!
    await assert.rejects(
      landingOrderService.place(page, channelId, fx.buyer(variantId, { phone: '12345678' }), RETURN, db),
      refused('INVALID_PHONE'),
    )
    const stranger = await fx.product({ title: 'Not on page' })
    const strangerView = await landingService.buildView({ ...page, products: [{ productId: stranger.id, highlight: null }] }, db)
    await assert.rejects(
      landingOrderService.place(page, channelId, fx.buyer(strangerView.products[0]!.defaultVariantId!), RETURN, db),
      refused('INVALID_LINES'),
    )
    const combo = await livePage('bundle', 2)
    await assert.rejects(
      landingOrderService.place(combo.page, channelId, fx.buyer(combo.view.products[0]!.defaultVariantId!), RETURN, db),
      refused('INVALID_LINES'),
    )
    const both = combo.view.products.map((p) => ({ variantId: p.defaultVariantId!, quantity: 1 }))
    const placed = await landingOrderService.place(combo.page, channelId, fx.buyer(both[0]!.variantId, { lines: both }), RETURN, db)
    assert.equal(placed.items.length, 2)
  })

  test('pre-order pages mark the order', async () => {
    const { channelId } = await fx.storefront()
    const { page, view } = await livePage('preorder')
    const placed = await landingOrderService.place(page, channelId, fx.buyer(view.products[0]!.defaultVariantId!), RETURN, db)
    const [order] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.match(order!.note ?? '', /^PRE-ORDER/)
  })

  test('phone numbers', () => {
    const n = landingOrderService.normalizePhone
    assert.equal(n('01712345678', 'BD'), '01712345678')
    assert.equal(n('+8801712345678', 'BD'), '01712345678')
    assert.equal(n('880 1712-345678', 'BD'), '01712345678')
    assert.equal(n('01212345678', 'BD'), null)
    assert.equal(n('0171234567', 'BD'), null)
    assert.equal(n('+44 7700 900123', 'GB'), '+447700900123')
  })
})

describe('render', () => {
  beforeEach(fx.cleanup)

  test('a page: escaped content, canonical, event bus, order URL; noindex until asked otherwise', async () => {
    const p = await fx.product({ title: 'Shirt <script>alert(1)</script>' })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: p.id }], language: 'en' }, db)
    const live = await landingService.update(SHOP, page.id, { published: true }, db)
    const html = renderLandingPage(await landingService.buildView(live, db), {
      origin: 'http://localhost:4321',
      orderUrl: `http://localhost:4321/api/lp/${live.slug}/order`,
    })
    assert.ok(html.startsWith('<!doctype html>'))
    assert.ok(!html.includes('<script>alert(1)</script>'))
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.ok(html.includes(`<link rel="canonical" href="http://localhost:4321/lp/${live.slug}">`))
    assert.ok(html.includes('w.softoTrack=function'))
    assert.ok(html.includes('noindex'))
    assert.ok(html.includes('name="viewport"'))
    // The hero price shows (its class is not the hidden spam-trap field's)
    assert.match(html, /<div class="hp">.*?1,250/)
    assert.equal((html.match(/\.hp\{/g) ?? []).length, 1)
    const indexable = await landingService.update(SHOP, page.id, { noindex: false }, db)
    const html2 = renderLandingPage(await landingService.buildView(indexable, db), { origin: 'http://localhost:4321', orderUrl: '/x' })
    assert.ok(!html2.includes('noindex'))
    assert.ok(html2.includes('application/ld+json'))
    // No script can close the data block early
    const data = /<script type="application\/json" id="lp-data">([\s\S]*?)<\/script>/.exec(html2)
    assert.ok(data)
    assert.doesNotThrow(() => JSON.parse(data[1]!))
  })

  test('uploaded images (absolute /api/files URLs) are served resized with a srcset; the hero image loads first', async () => {
    const p = await fx.product({ images: [{ url: 'http://localhost:3000/api/files/default/panjabi.webp', alt: 'Demo panjabi' }] })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: p.id }], language: 'en' }, db)
    const html = renderLandingPage(await landingService.buildView(page, db, { preview: true }), { origin: 'http://localhost:4321', orderUrl: '/x' })
    assert.match(html, /<img src="http:\/\/localhost:3000\/api\/files\/default\/panjabi\.webp\?width=\d+" srcset="[^"]+ 360w/)
    assert.match(html, /fetchpriority="high"/)
    const outside = await fx.product({ images: [{ url: 'https://cdn.example.com/a.jpg', alt: 'Demo' }] })
    const page2 = await landingService.createFromTemplate(SHOP, { template: 'single-long', products: [{ productId: outside.id }], language: 'en' }, db)
    const html2 = renderLandingPage(await landingService.buildView(page2, db, { preview: true }), { origin: 'http://localhost:4321', orderUrl: '/x' })
    assert.ok(html2.includes('src="https://cdn.example.com/a.jpg"'))
    assert.ok(!html2.includes('cdn.example.com/a.jpg?width'))
  })

  test('a description always ships; the script leaves server-rendered prices alone; off-screen sections skip layout', async () => {
    const p = await fx.product({ descriptionHtml: `<p>${'Soft cotton &amp; neat stitching. '.repeat(10)}</p>` })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-offer', products: [{ productId: p.id }], language: 'en' }, db)
    const doc = page.document as LandingDocument
    const noSub = { ...doc, sections: doc.sections.map((s) => (s.type === 'hero' ? { ...s, subheadline: '' } : s)) }
    const edited = await landingService.update(SHOP, page.id, { document: noSub }, db)
    const html = renderLandingPage(await landingService.buildView(edited, db, { preview: true }), { origin: 'http://localhost:4321', orderUrl: '/x' })
    const m = /<meta name="description" content="([^"]*)">/.exec(html)
    assert.ok(m, 'meta description')
    assert.ok(m[1]!.startsWith('Soft cotton'))
    assert.ok(m[1]!.length <= 160)
    assert.ok(!m[1]!.includes('<p>'))
    assert.ok(html.includes('if(el.innerHTML!==h)'))
    assert.match(html, /\.sec\{[^}]*content-visibility:auto/)
  })

  test('preview says so and never indexes', async () => {
    const p = await fx.product()
    const page = await landingService.createFromTemplate(SHOP, { template: 'flash-sale', products: [{ productId: p.id }] }, db)
    const html = renderLandingPage(await landingService.buildView(page, db, { preview: true }), {
      origin: 'http://localhost:4321',
      orderUrl: '/x',
      preview: true,
    })
    assert.ok(html.includes('noindex'))
    assert.match(html, /"preview":true/)
  })

  test('money in taka', () => {
    assert.equal(landing.formatMoney(125000, 'BDT'), '৳1,250')
    assert.equal(landing.formatMoney(12345600, 'BDT'), '৳1,23,456')
  })
})

describe('public routes', () => {
  beforeEach(fx.cleanup)

  async function published() {
    const p = await fx.product({ title: 'Route Shirt' })
    const page = await landingService.createFromTemplate(SHOP, { template: 'single-offer', products: [{ productId: p.id }] }, db)
    const live = await landingService.update(SHOP, page.id, { published: true }, db)
    const view = await landingService.buildView(live, db)
    return { live, variantId: view.products[0]!.defaultVariantId! }
  }

  test('GET serves published pages only, with cache headers', async () => {
    const { live } = await published()
    const res = await landingRoutes.request(`/lp/${live.slug}`, { headers: { 'x-landing-origin': 'http://localhost:4321' } })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    const shared = await landingRoutes.request(`/lp/${live.slug}`)
    assert.match(shared.headers.get('cache-control') ?? '', /^public, .*s-maxage=60/)
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
    const html = await res.text()
    assert.ok(html.includes(`http://localhost:4321/api/lp/${live.slug}/order`))
    await landingService.update(SHOP, live.id, { published: false }, db)
    assert.equal((await landingRoutes.request(`/lp/${live.slug}`)).status, 404)
    assert.equal((await landingRoutes.request('/lp/..%2Fetc')).status, 404)
  })

  test('POST places the order; honeypot, bad input and unknown pages are refused', async () => {
    const { live, variantId } = await published()
    const post = (slug: string, body: unknown) =>
      landingRoutes.request(`/lp/${slug}/order`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
        body: JSON.stringify(body),
      })
    const ok = await post(live.slug, fx.buyer(variantId))
    assert.equal(ok.status, 200, await ok.clone().text())
    const body = (await ok.json()) as { orderNumber: number; eventId: string }
    assert.ok(body.orderNumber > 0)
    assert.equal(ok.headers.get('access-control-allow-origin'), '*')
    assert.equal((await post(live.slug, { ...fx.buyer(variantId), website: 'spam.example' })).status, 400)
    const bad = await post(live.slug, { ...fx.buyer(variantId), name: '' })
    assert.equal(bad.status, 400)
    assert.equal(((await bad.json()) as { code: string }).code, 'INVALID_INPUT')
    const phone = await post(live.slug, fx.buyer(variantId, { phone: '999' }))
    assert.equal(phone.status, 400)
    assert.equal((await post('no-such-page', fx.buyer(variantId))).status, 404)
    const pre = await landingRoutes.request(`/lp/${live.slug}/order`, { method: 'OPTIONS' })
    assert.equal(pre.status, 204)
  })
})
