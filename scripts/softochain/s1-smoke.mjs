#!/usr/bin/env node
// S1 proof (docs/softochain/reports/S1-base-test.md): two shops on local subdomains in TENANCY_MODE=multi,
// a cash-on-delivery order, BDT + Bangla, and data isolation between the shops. HTTP only: talks to a running app
// (APP_URL, default http://localhost:3000) with ROOT_DOMAIN=localhost:4321 so shop hosts look like <slug>.localhost:4321.
//
//   node scripts/softochain/s1-smoke.mjs
//
// Each check prints PASS or FAIL with the evidence; exit code 1 if any check fails. Uses throwaway accounts.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const APP = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const ROOT = process.env.ROOT_DOMAIN ?? 'localhost:4321'
const run = randomBytes(3).toString('hex')
let failed = 0

const check = async (name, fn) => {
  try {
    const evidence = await fn()
    console.log(`PASS  ${name}${evidence ? `  -> ${evidence}` : ''}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split('\n').join('\n      ')}`)
  }
}

async function http(method, path, { body, cookie, host, headers = {} } = {}) {
  const res = await fetch(APP + path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: APP,
      ...(cookie && { cookie }),
      ...(host && { 'x-forwarded-host': host }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // not JSON
  }
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0])
  return { status: res.status, body: json ?? text, cookie: set.length ? set.join('; ') : undefined }
}
const api = (m, p, o) => http(m, `/api/v1${p}`, o)
const need = (r, status = 200) => {
  assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`)
  return r.body
}

async function makeOwner(label) {
  const email = `s1-${label}-${run}@example.test`
  const r = await http('POST', '/api/auth/sign-up/email', {
    body: { email, password: 'S1-Passw0rd!-test', name: `S1 owner ${label}` },
  })
  need(r)
  return { email, cookie: r.cookie }
}

const shops = {}
async function setUpShop(label, productTitle) {
  const owner = await makeOwner(label)
  const shop = need(await api('GET', '/admin/shop', { cookie: owner.cookie }))
  const s = { ...owner, id: shop.id, slug: shop.slug, host: `${shop.slug}.${ROOT}` }
  need(await api('PATCH', '/admin/shop', { cookie: s.cookie, body: { name: `S1 ${label} ${run}`, currency: 'BDT', language: 'bn' } }))
  const product = need(
    await api('POST', '/admin/products', {
      cookie: s.cookie,
      body: {
        title: productTitle,
        status: 'active',
        priceCents: 50000,
      },
    }),
  )
  s.productId = product.id ?? product.product?.id
  s.variantId = product.variants?.[0]?.id ?? product.product?.variants?.[0]?.id
  s.product = product
  need(await api('POST', '/admin/payment-methods', { cookie: s.cookie, body: { name: 'Cash on Delivery', instructions: 'Pay the courier when the parcel arrives.', active: true } }))
  need(await api('POST', '/admin/shipping-rates', { cookie: s.cookie, body: { name: 'Inside Dhaka', priceCents: 6000, active: true } }))
  shops[label] = s
  return s
}

console.log(`S1 smoke against ${APP}, root domain ${ROOT}, run ${run}\n`)

await check('two owners sign up and each gets its own shop', async () => {
  await setUpShop('alpha', 'Alpha Panjabi')
  await setUpShop('beta', 'Beta Saree')
  assert.notEqual(shops.alpha.id, shops.beta.id)
  assert.notEqual(shops.alpha.slug, shops.beta.slug)
  return `${shops.alpha.host} and ${shops.beta.host}`
})

await check('each subdomain resolves to its own shop on the storefront', async () => {
  for (const s of Object.values(shops)) {
    const shop = need(await api('GET', '/storefront/shop', { host: s.host }))
    assert.equal(shop.id, s.id, `${s.host} resolved to ${shop.id}`)
  }
  return 'alpha host -> alpha shop, beta host -> beta shop'
})

await check('an unknown subdomain and the bare root resolve to no shop', async () => {
  const unknown = await api('GET', '/storefront/shop', { host: `nobody-${run}.${ROOT}` })
  const root = await api('GET', '/storefront/shop', { host: ROOT })
  assert.ok(unknown.status >= 400, `unknown host answered ${unknown.status}`)
  assert.ok(root.status >= 400, `root answered ${root.status}`)
  return `unknown ${unknown.status}, root ${root.status}`
})

await check('BDT currency and Bangla language are set per shop and exposed on the storefront', async () => {
  const shop = need(await api('GET', '/storefront/shop', { host: shops.alpha.host }))
  assert.equal(shop.currencyCode, 'BDT')
  assert.equal(shop.languageCode, 'bn')
  const other = need(await api('GET', '/storefront/shop', { host: shops.beta.host }))
  return `alpha: currencyCode=${shop.currencyCode} languageCode=${shop.languageCode}; beta: ${other.currencyCode}/${other.languageCode}`
})

await check('catalog isolation: each storefront lists only its own product', async () => {
  const a = need(await api('GET', '/storefront/products', { host: shops.alpha.host }))
  const b = need(await api('GET', '/storefront/products', { host: shops.beta.host }))
  const titles = (x) => x.nodes.map((p) => p.title)
  assert.deepEqual(titles(a), ['Alpha Panjabi'])
  assert.deepEqual(titles(b), ['Beta Saree'])
  return `alpha=${JSON.stringify(titles(a))} beta=${JSON.stringify(titles(b))}`
})

let order
await check('cash on delivery order: cart -> complete on the alpha shop', async () => {
  const s = shops.alpha
  const cart = need(await api('POST', '/storefront/carts', { host: s.host, body: { lines: [{ merchandiseId: s.variantId, quantity: 2 }] } }))
  const cartId = cart.id ?? cart.cart?.id
  const options = need(await api('GET', `/storefront/carts/${cartId}/checkout-options`, { host: s.host }))
  const rate = options.shippingRates?.[0] ?? options.shipping?.[0]
  const method = options.paymentMethods?.[0] ?? options.payment?.[0]
  assert.ok(method, `no payment method in checkout options: ${JSON.stringify(options).slice(0, 300)}`)
  const done = need(
    await api('POST', `/storefront/carts/${cartId}/complete`, {
      host: s.host,
      body: {
        email: `buyer-${run}@example.test`,
        name: 'রহিম উদ্দিন',
        phone: '01700000000',
        shippingAddress: { lastName: 'উদ্দিন', firstName: 'রহিম', address1: 'House 1, Road 2, Dhanmondi', city: 'Dhaka', countryCode: 'BD', zip: '1205' },
        shippingRateId: rate?.id,
        paymentMethodId: method.id,
      },
    }),
  )
  order = { id: done.orderId, number: done.orderNumber }
  assert.ok(order.id, `no order in ${JSON.stringify(done).slice(0, 300)}`)
  return `order #${order.number} (${order.id}), paymentUrl=${done.paymentUrl}`
})

await check('the order is in alpha admin, in BDT, unpaid (COD), and is not visible to beta', async () => {
  const a = need(await api('GET', '/admin/orders', { cookie: shops.alpha.cookie }))
  const b = need(await api('GET', '/admin/orders', { cookie: shops.beta.cookie }))
  const list = (x) => x.items ?? x.orders ?? x
  assert.equal(list(a).length, 1, `alpha orders: ${JSON.stringify(a).slice(0, 300)}`)
  assert.equal(list(b).length, 0, `beta orders: ${JSON.stringify(b).slice(0, 300)}`)
  const o = list(a)[0]
  assert.equal(o.currency, 'BDT')
  return `alpha ${list(a).length} order (currency ${o.currency}, financial ${o.financialStatus ?? o.paymentStatus}), beta ${list(b).length}`
})

await check('beta cannot read alpha resources by id (admin session and storefront)', async () => {
  const p = await api('GET', `/admin/products/${shops.alpha.productId}`, { cookie: shops.beta.cookie })
  const o = await api('GET', `/admin/orders/${order.id}`, { cookie: shops.beta.cookie })
  const sp = await api('GET', `/storefront/products/${shops.alpha.productId}`, { host: shops.beta.host })
  for (const [what, r] of [['admin product', p], ['admin order', o], ['storefront product', sp]]) {
    assert.ok(r.status === 404 || r.status === 403, `${what}: got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`)
  }
  return `admin product ${p.status}, admin order ${o.status}, storefront product ${sp.status}`
})

await check('beta cannot place alpha product in its own cart', async () => {
  const r = await api('POST', '/storefront/carts', { host: shops.beta.host, body: { lines: [{ merchandiseId: shops.alpha.variantId, quantity: 1 }] } })
  const lines = r.body?.lines ?? r.body?.cart?.lines
  assert.ok(r.status >= 400 || !lines?.length, `cart accepted alpha variant: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`)
  return `status ${r.status}, lines ${lines?.length ?? 0}`
})

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
