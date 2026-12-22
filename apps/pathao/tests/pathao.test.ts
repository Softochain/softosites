import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { CourierError, type BookingInput, type CourierCtx } from '@shopnex/courier-kit'
import { mockTransport } from '@shopnex/courier-kit/testing'
import { BASES, clearTokens, mapStatus, pathao } from '../src/adapter'

const creds = { clientId: 'cid-1234', clientSecret: 'csecret-9999', username: 'm@shop.test', password: 'pw-secret-1' }
const input: BookingInput = {
  orderId: 'o1',
  orderNumber: 1,
  reference: 'SN-1',
  recipient: { name: 'Rahim Uddin', phone: '01712345678', address: 'House 5, Road 3, Dhanmondi', city: 'Dhaka', zone: 'Dhaka', zip: '1209' },
  codAmount: 1251,
  weightKg: 0.25,
  itemCount: 2,
  valueAmount: 1251,
  description: 'Mug x2',
  note: '',
  location: { cityId: '1', zoneId: '298' },
}

function server() {
  let issued = 0
  return mockTransport((c) => {
    if (c.url.endsWith('/issue-token')) {
      issued++
      return { body: { token_type: 'Bearer', expires_in: 432000, access_token: `tok${issued}`, refresh_token: `ref${issued}` } }
    }
    if (c.url.endsWith('/stores')) return { body: { data: { data: [{ store_id: 77, store_name: 'Main' }] } } }
    if (c.url.endsWith('/city-list')) return { body: { data: { data: [{ city_id: 1, city_name: 'Dhaka' }] } } }
    if (c.url.endsWith('/cities/1/zone-list')) return { body: { data: { data: [{ zone_id: 298, zone_name: 'Dhanmondi' }] } } }
    if (c.url.endsWith('/zones/298/area-list')) return { body: { data: { data: [{ area_id: 5, area_name: 'Road 3' }] } } }
    if (c.url.endsWith('/orders') && c.method === 'POST') return { body: { code: 200, data: { consignment_id: 'DL121224VS8TTJ', merchant_order_id: c.body.merchant_order_id, order_status: 'Pending', delivery_fee: 60 } } }
    if (c.url.endsWith('/info')) return { body: { data: { consignment_id: 'DL1', order_status: 'Delivered', order_status_slug: 'Delivered', merchant_order_id: 'SN-1' } } }
    return { status: 404 }
  })
}
const ctxOf = (m: ReturnType<typeof server>, over: Partial<CourierCtx> = {}): CourierCtx => ({ creds, mode: 'sandbox', storeId: '77', ...m.transport, ...over })

beforeEach(() => clearTokens())

describe('pathao', () => {
  test('sandbox and live use different hosts', async () => {
    const m = server()
    await pathao.connect(ctxOf(m))
    await pathao.connect(ctxOf(m, { mode: 'live' }))
    assert.ok(m.calls[0]!.url.startsWith(BASES.sandbox))
    assert.ok(m.calls[1]!.url.startsWith(BASES.live))
    assert.equal(m.calls[0]!.body.grant_type, 'password')
  })

  test('a token is fetched once and reused', async () => {
    const m = server()
    const ctx = ctxOf(m)
    await pathao.listStores(ctx)
    await pathao.listStores(ctx)
    assert.equal(m.calls.filter((c) => c.url.endsWith('/issue-token')).length, 1)
    assert.equal(m.calls.at(-1)!.headers.authorization, 'Bearer tok1')
  })

  test('a 401 gets one fresh login and a retry', async () => {
    let stale = true
    const m = mockTransport((c) => {
      if (c.url.endsWith('/issue-token')) return { body: { access_token: stale ? 'old' : 'new', refresh_token: 'r', expires_in: 3600 } }
      if (c.headers.authorization === 'Bearer old') {
        stale = false
        return { status: 401, body: { message: 'Unauthenticated' } }
      }
      return { body: { data: { data: [{ store_id: 1, store_name: 'A' }] } } }
    })
    assert.deepEqual(await pathao.listStores(ctxOf(m as never)), [{ id: '1', name: 'A' }])
  })

  test('books a parcel with the right fields', async () => {
    const m = server()
    const r = await pathao.book(ctxOf(m), input)
    assert.equal(r.consignmentId, 'DL121224VS8TTJ')
    assert.equal(r.deliveryFee, 60)
    const sent = m.calls.find((c) => c.url.endsWith('/orders'))!.body
    assert.equal(sent.store_id, 77)
    assert.equal(sent.merchant_order_id, 'SN-1')
    assert.equal(sent.amount_to_collect, 1251)
    assert.equal(sent.item_weight, 0.5) // Pathao's minimum
    assert.equal(sent.recipient_city, 1)
    assert.equal(sent.delivery_type, 48)
  })

  test('booking without a pickup store is refused before any call', async () => {
    const m = server()
    await assert.rejects(pathao.book(ctxOf(m, { storeId: undefined }), input), /pickup store/)
    assert.equal(m.calls.length, 0)
  })

  test('locate matches city, zone and area by name', async () => {
    const m = server()
    const out = await pathao.locate(ctxOf(m), { city: 'Dhaka', zone: 'Dhanmondi', zip: '1209', text: 'House 5, Road 3, Dhanmondi' })
    assert.deepEqual(out, { cityId: '1', zoneId: '298', areaId: '5', areaName: 'Road 3' })
  })

  test('credentials stay out of errors', async () => {
    const m = mockTransport(() => ({ status: 400, body: { message: 'bad csecret-9999 / pw-secret-1' } }))
    await assert.rejects(pathao.connect(ctxOf(m as never)), (e: Error) => e instanceof CourierError && !/csecret-9999|pw-secret-1/.test(e.message))
  })

  test('status mapping', () => {
    assert.equal(mapStatus('order.delivered'), 'delivered')
    assert.equal(mapStatus('order.picked'), 'picked_up')
    assert.equal(mapStatus('order.at-the-sorting-hub'), 'in_transit')
    assert.equal(mapStatus('order.assigned-for-delivery'), 'out_for_delivery')
    assert.equal(mapStatus('order.on-hold'), 'on_hold')
    assert.equal(mapStatus('order.delivery-failed'), 'failed')
    assert.equal(mapStatus('order.returned'), 'returned')
    assert.equal(mapStatus('order.paid-return'), 'returned')
    assert.equal(mapStatus('order.pickup-cancelled'), 'cancelled')
    assert.equal(mapStatus('order.partial-delivery'), 'partial_delivered')
  })

  test('webhook: checks the signature header, echoes the integration secret, parses the event', () => {
    const body = JSON.stringify({ event: 'order.delivered', consignment_id: 'DL1', merchant_order_id: 'SN-1', updated_at: '2026-01-01 10:00:00', collected_amount: 1251 })
    assert.equal(pathao.webhook!({ headers: new Headers({ 'x-pathao-signature': 'wrong' }), rawBody: body }, 'integ-secret').ok, false)
    assert.equal(pathao.webhook!({ headers: new Headers(), rawBody: body }, 'integ-secret').ok, false)
    const ok = pathao.webhook!({ headers: new Headers({ 'x-pathao-signature': 'integ-secret' }), rawBody: body }, 'integ-secret')
    assert.ok(ok.ok)
    if (ok.ok) {
      assert.equal(ok.respondHeaders?.['X-Pathao-Merchant-Webhook-Integration-Secret'], 'integ-secret')
      assert.equal(ok.update?.status, 'delivered')
      assert.equal(ok.update?.consignmentId, 'DL1')
    }
  })

  test('webhook: events without a status are accepted and ignored', () => {
    const h = new Headers({ 'x-pathao-signature': 's3cretvalue' })
    for (const event of ['order.created', 'order.updated', 'store.created']) {
      const r = pathao.webhook!({ headers: h, rawBody: JSON.stringify({ event, consignment_id: 'X' }) }, 's3cretvalue')
      assert.ok(r.ok && r.update === null, event)
    }
  })

  test('fetchStatus reads the consignment info', async () => {
    const m = server()
    const u = await pathao.fetchStatus(ctxOf(m), 'DL1')
    assert.equal(u.status, 'delivered')
  })

  test('cancel is honestly unavailable', async () => {
    assert.equal(pathao.capabilities.cancel, false)
    await assert.rejects(pathao.cancel(ctxOf(server()), 'DL1', 'x'), /no cancel API/)
    assert.equal(pathao.verified, false)
  })
})
