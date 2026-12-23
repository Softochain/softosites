import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { harness, mockTransport, order } from '@shopnex/courier-kit/testing'
import { mapStatus, steadfast } from '../src/adapter'
import { migrationsFolder } from '../src/migrations'
import { SCHEMA } from '../src/schema'

const KEYS = { apiKey: 'api-key-AAAA', secretKey: 'secret-key-BBBB' }

function courier() {
  let n = 100
  return mockTransport((c) => {
    if (c.url.endsWith('/get_balance')) return { body: { status: 200, current_balance: 0 } }
    if (c.url.endsWith('/create_order')) {
      return { body: { status: 200, message: 'ok', consignment: { consignment_id: ++n, invoice: c.body.invoice, tracking_code: `TC${n}`, status: 'in_review' } } }
    }
    if (c.url.endsWith('/create_order/bulk-order')) {
      return { body: (c.body as { invoice: string }[]).map((p) => (p.invoice === 'SN-3' ? { invoice: p.invoice, status: 'error', error: 'bad phone' } : { invoice: p.invoice, status: 'success', consignment_id: ++n, tracking_code: `TC${n}` })) }
    }
    if (c.url.includes('/status_by_cid/')) return { body: { status: 200, delivery_status: 'delivered' } }
    return { status: 404 }
  })
}

const setup = async (orders = [order(1)]) => {
  const m = courier()
  const h = await harness({ adapter: steadfast, schema: SCHEMA, migrationsFolder, transport: m.transport, orders })
  await h.service.connect(h.shop, KEYS, 'live')
  return { m, h }
}

describe('steadfast adapter', () => {
  test('status mapping covers the published values', () => {
    assert.equal(mapStatus('in_review'), 'booked')
    assert.equal(mapStatus('hold'), 'on_hold')
    assert.equal(mapStatus('delivered_approval_pending'), 'delivered')
    assert.equal(mapStatus('partial_delivered'), 'partial_delivered')
    assert.equal(mapStatus('cancelled_approval_pending'), 'cancelled')
    assert.equal(mapStatus('partial_delivered_return_proccessing'), 'returning')
    assert.equal(mapStatus('partial_delivered_return_received'), 'returned')
    assert.equal(mapStatus('unknown'), 'booked')
  })

  test('webhook needs the right bearer token', () => {
    const body = JSON.stringify({ consignment_id: 5, invoice: 'SN-1', status: 'delivered', updated_at: 'x' })
    const bad = steadfast.webhook!({ headers: new Headers({ authorization: 'Bearer nope' }), rawBody: body }, 'tok123456')
    assert.equal(bad.ok, false)
    const none = steadfast.webhook!({ headers: new Headers(), rawBody: body }, 'tok123456')
    assert.equal(none.ok, false)
    const good = steadfast.webhook!({ headers: new Headers({ authorization: 'Bearer tok123456' }), rawBody: body }, 'tok123456')
    assert.ok(good.ok && good.update?.status === 'delivered' && good.update.consignmentId === '5')
  })
})

describe('steadfast service flow', () => {
  test('connect seals credentials and sends them as headers; none reach the config', async () => {
    const { m, h } = await setup()
    assert.equal(m.calls[0]!.headers['api-key'], KEYS.apiKey)
    assert.equal(JSON.stringify(h.kv.get('config')).includes('secret-key-BBBB'), false)
    assert.deepEqual((await h.service.connection(h.shop)).set, { apiKey: true, secretKey: true })
  })

  test('books an order: COD, address, reference; saves the consignment', async () => {
    const { m, h } = await setup()
    const row = await h.service.book(h.shop, 'o1')
    assert.equal(row.consignmentId, '101')
    assert.equal(row.trackingCode, 'TC101')
    const sent = m.calls.find((c) => c.url.endsWith('/create_order'))!.body
    assert.equal(sent.invoice, 'SN-1')
    assert.equal(sent.cod_amount, 1251)
    assert.equal(sent.recipient_phone, '01712345678')
    assert.match(sent.recipient_address, /Dhanmondi/)
    await assert.rejects(h.service.book(h.shop, 'o1'), /already booked/)
  })

  test('a courier error is shown without credentials, and the order can be retried', async () => {
    const m = mockTransport((c) => (c.url.endsWith('/get_balance') ? { body: { status: 200 } } : { status: 400, body: { message: 'bad secret-key-BBBB' } }))
    const h = await harness({ adapter: steadfast, schema: SCHEMA, migrationsFolder, transport: m.transport, orders: [order(1)] })
    await h.service.connect(h.shop, KEYS, 'live')
    await assert.rejects(h.service.book(h.shop, 'o1'), (e: Error) => !e.message.includes('secret-key-BBBB'))
    assert.equal((await h.store.get(h.shop as never, 'o1'))?.state, 'failed')
  })

  test('bulk booking uses one call and reports each parcel', async () => {
    const { m, h } = await setup([order(1), order(2), order(3)])
    const out = await h.service.bookMany(h.shop, ['o1', 'o2', 'o3'])
    assert.equal(m.calls.filter((c) => c.url.endsWith('/bulk-order')).length, 1)
    assert.deepEqual(out.map((r) => r.ok), [true, true, false])
    assert.equal(out[2]!.error, 'bad phone')
  })

  test('status updates are idempotent and fulfil the order once', async () => {
    const { h } = await setup()
    await h.service.book(h.shop, 'o1')
    const upd = { consignmentId: '101', status: 'in_transit' as const, rawStatus: 'in_transit' }
    assert.equal(await h.service.applyUpdate(h.shop, upd, 'webhook'), 'applied')
    assert.equal(await h.service.applyUpdate(h.shop, upd, 'webhook'), 'ignored')
    assert.equal(h.calls.filter((c) => c.path.endsWith('/fulfill')).length, 1)
    assert.equal((h.calls.find((c) => c.path.endsWith('/fulfill'))!.body as { trackingCompany: string }).trackingCompany, 'Steadfast')
    assert.equal(await h.service.applyUpdate(h.shop, { ...upd, status: 'delivered', rawStatus: 'delivered' }, 'webhook'), 'applied')
    // a late "in_transit" after delivered is ignored
    assert.equal(await h.service.applyUpdate(h.shop, upd, 'webhook'), 'ignored')
    assert.deepEqual((await h.store.events(h.shop, 'o1')).map((e) => e.kind).sort(), ['delivered', 'in_transit', 'shipped'])
  })

  test('webhook: unknown token, wrong secret, right secret', async () => {
    const { h } = await setup()
    await h.service.book(h.shop, 'o1')
    const secret = (await h.service.webhookSecret(h.shop))!
    const token = await h.store.hookToken(h.shop as never)
    const body = JSON.stringify({ consignment_id: 101, invoice: 'SN-1', status: 'delivered' })
    assert.equal((await h.service.handleWebhook('nope', { headers: new Headers(), rawBody: body })).status, 404)
    assert.equal((await h.service.handleWebhook(token, { headers: new Headers({ authorization: 'Bearer wrong' }), rawBody: body })).status, 401)
    const ok = await h.service.handleWebhook(token, { headers: new Headers({ authorization: `Bearer ${secret}` }), rawBody: body })
    assert.equal(ok.status, 200)
    assert.equal((await h.store.get(h.shop as never, 'o1'))?.status, 'delivered')
  })

  test('polling picks up a status the webhook missed', async () => {
    const { h } = await setup()
    await h.service.book(h.shop, 'o1')
    assert.equal(await h.service.pollShop(h.shop), 1)
    assert.equal((await h.store.get(h.shop as never, 'o1'))?.status, 'delivered')
  })

  test('an order update that fails is kept and retried by the next poll', async () => {
    const m = courier()
    const h = await harness({ adapter: steadfast, schema: SCHEMA, migrationsFolder, transport: m.transport, orders: [order(1)], failFulfill: true })
    await h.service.connect(h.shop, KEYS, 'live')
    await h.service.book(h.shop, 'o1')
    await h.service.applyUpdate(h.shop, { consignmentId: '101', status: 'in_transit', rawStatus: 'x' }, 'webhook')
    assert.equal((await h.store.unapplied(h.shop, 'o1')).length, 2)
    h.orders.get('o1')!.fulfillmentStatus = 'fulfilled' // fixed meanwhile
    await h.service.pollAll()
    assert.equal((await h.store.unapplied(h.shop, 'o1')).length, 0)
  })

  test('cancel: no courier API, so the merchant marks it cancelled', async () => {
    const { h } = await setup()
    await h.service.book(h.shop, 'o1')
    await assert.rejects(h.service.cancel(h.shop, 'o1'), /no cancel call/)
    await h.service.cancel(h.shop, 'o1', { localOnly: true })
    assert.equal((await h.store.get(h.shop as never, 'o1'))?.status, 'cancelled')
  })
})
