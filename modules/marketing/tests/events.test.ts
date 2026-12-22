// Hashing and the platform payloads (Meta CAPI, TikTok Events API, GA4 Measurement Protocol).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ga4Body, gaClientId, hashedUser, metaBody, purchaseEventId, tiktokBody, type TrackedEvent } from '../src/events'
import { hashEmail, hashPhone, normalizeEmail, normalizePhone, sha256 } from '../src/hash'
import { seoChecklist } from '../src/checklist'

// Reference values computed outside Node (coreutils sha256sum)
const EMAIL_HASH = '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b' // test@example.com
const PHONE_HASH = 'c327520f85b0c6058fed05dfc0a63d8755f325b6ea1b550824f4a8e380d75de1' // 8801712345678

test('emails are trimmed and lowercased before SHA-256', () => {
  assert.equal(sha256('test@example.com'), EMAIL_HASH)
  assert.equal(hashEmail('  Test@Example.COM '), EMAIL_HASH)
  assert.equal(normalizeEmail('not an email'), null)
  assert.equal(hashEmail(''), null)
})

test('phones become digits with the country code', () => {
  assert.equal(normalizePhone('+880 1712-345678'), '8801712345678')
  assert.equal(normalizePhone('01712345678', '880'), '8801712345678')
  assert.equal(normalizePhone('008801712345678', '880'), '8801712345678')
  assert.equal(normalizePhone('8801712345678', '880'), '8801712345678')
  assert.equal(normalizePhone('01712345678'), '01712345678', 'no country code: used as it is')
  assert.equal(normalizePhone('12-34'), null)
  assert.equal(hashPhone('+880 1712 345678'), PHONE_HASH)
  assert.equal(hashPhone('01712-345678', '880'), PHONE_HASH)
})

test('hashedUser never carries the plain values', () => {
  const u = hashedUser({ email: 'test@example.com', phone: '01712345678', customerId: 'cust_1' }, '880')
  assert.deepEqual(u, { em: EMAIL_HASH, ph: PHONE_HASH, externalId: sha256('cust_1') })
  assert.ok(!JSON.stringify(u).includes('example.com'))
})

const purchase: TrackedEvent = {
  name: 'Purchase',
  eventId: purchaseEventId('ord-1'),
  time: 1_766_000_000,
  url: 'https://demo.example/checkout',
  value: 1499.999,
  currency: 'BDT',
  orderId: 'ord-1',
  items: [{ id: 'p1', name: 'Shirt', price: 749.5, quantity: 2, variant: 'Red' }],
  user: { em: EMAIL_HASH, ph: PHONE_HASH, fbp: 'fb.1.1.2', fbc: 'fb.1.1.abc', ttclid: 'tt1', ip: '203.0.113.5', userAgent: 'UA' },
}

test('the purchase event id is shared with the browser', () => {
  assert.equal(purchase.eventId, 'order_ord-1')
})

test('Meta CAPI payload shape', () => {
  const body = metaBody(purchase, { testEventCode: 'TEST1' })
  assert.equal(body.test_event_code, 'TEST1')
  const [d] = body.data
  assert.equal(d!.event_name, 'Purchase')
  assert.equal(d!.event_id, 'order_ord-1')
  assert.equal(d!.event_time, 1_766_000_000)
  assert.equal(d!.action_source, 'website')
  assert.equal(d!.event_source_url, 'https://demo.example/checkout')
  assert.deepEqual(d!.user_data, { em: [EMAIL_HASH], ph: [PHONE_HASH], fbp: 'fb.1.1.2', fbc: 'fb.1.1.abc', client_ip_address: '203.0.113.5', client_user_agent: 'UA' })
  assert.deepEqual(d!.custom_data, { value: 1500, currency: 'BDT', content_type: 'product', content_ids: ['p1'], contents: [{ id: 'p1', quantity: 2, item_price: 749.5 }], num_items: 2, order_id: 'ord-1' })
  assert.equal('test_event_code' in metaBody(purchase, {}), false)
})

test('TikTok Events API payload shape', () => {
  const body = tiktokBody(purchase, { pixelId: 'CPIXEL1234', testEventCode: 'TEST2' })
  assert.equal(body.event_source, 'web')
  assert.equal(body.event_source_id, 'CPIXEL1234')
  assert.equal(body.test_event_code, 'TEST2')
  const [d] = body.data
  assert.equal(d!.event, 'CompletePayment')
  assert.equal(d!.event_id, 'order_ord-1')
  assert.deepEqual(d!.user, { email: EMAIL_HASH, phone: PHONE_HASH, ttclid: 'tt1', ip: '203.0.113.5', user_agent: 'UA' })
  assert.deepEqual(d!.page, { url: 'https://demo.example/checkout' })
  assert.equal((d!.properties as { order_id: string }).order_id, 'ord-1')
  assert.equal(tiktokBody({ ...purchase, name: 'Lead' }, { pixelId: 'C1' }).data[0]!.event, 'SubmitForm')
})

test('GA4 Measurement Protocol payload: purchase with transaction_id and the _ga client id', () => {
  const body = ga4Body({ ...purchase, user: { ...purchase.user, gaClientId: 'GA1.1.123456.789' } })
  assert.equal(body.client_id, '123456.789')
  assert.equal(body.timestamp_micros, 1_766_000_000_000_000)
  const [e] = body.events
  assert.equal(e!.name, 'purchase')
  assert.equal(e!.params.transaction_id, 'ord-1')
  assert.equal(e!.params.value, 1500)
  assert.deepEqual(e!.params.items, [{ item_id: 'p1', item_name: 'Shirt', item_variant: 'Red', price: 749.5, quantity: 2 }])
  // Without a cookie the client id is stable for the same order
  assert.equal(gaClientId(purchase), gaClientId({ ...purchase }))
  assert.match(gaClientId(purchase), /^\d+\.\d+$/)
})

test('SEO checklist scores a page', () => {
  const empty = seoChecklist({ title: '', description: '' })
  assert.ok(empty.score < 40)
  const good = seoChecklist({
    title: 'Red cotton shirt for summer | Demo Shop',
    description: 'A breathable red cotton shirt for hot days, with free delivery across Dhaka and easy returns.',
    focusKeyword: 'red cotton shirt',
    slug: 'red-cotton-shirt',
    canonical: 'https://demo.example/products/red-cotton-shirt',
    socialImage: 'https://demo.example/og.jpg',
  })
  assert.equal(good.score, 100)
  const noindex = seoChecklist({ title: 'Red cotton shirt for summer | Demo Shop', description: 'x', noindex: true })
  assert.equal(noindex.checks.find((c) => c.id === 'indexable')!.ok, false)
})
