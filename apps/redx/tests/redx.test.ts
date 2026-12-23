import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { BookingInput, CourierCtx } from '@shopnex/courier-kit'
import { mockTransport } from '@shopnex/courier-kit/testing'
import { BASES, mapStatus, pickArea, redx } from '../src/adapter'

const creds = { token: 'jwt.token.value-12345' }
const input: BookingInput = {
  orderId: 'o1',
  orderNumber: 1,
  reference: 'SN-1',
  recipient: { name: 'Rahim Uddin', phone: '01712345678', address: 'House 5, Road 3, Dhanmondi', city: 'Dhaka', zone: 'Dhaka', zip: '1209' },
  codAmount: 1251,
  weightKg: 1.5,
  itemCount: 2,
  valueAmount: 1251,
  description: 'Mug x2',
  note: 'call first',
  location: { areaId: '1', areaName: 'Dhanmondi' },
}
const areas = [
  { id: 1, name: 'Dhanmondi' },
  { id: 2, name: 'Mirpur' },
  { id: 3, name: 'Dhaka' },
]

function server() {
  return mockTransport((c) => {
    if (c.url.endsWith('/areas')) return { body: { areas: areas.map((a) => ({ id: a.id, name: a.name })) } }
    if (c.url.endsWith('/pickup/stores')) return { body: { pickup_stores: [{ id: 9, name: 'Warehouse' }] } }
    if (c.url.endsWith('/parcel') && c.method === 'POST') return { body: { tracking_id: '21A427TUHK4R' } }
    if (c.url.endsWith('/parcels') && c.method === 'PATCH') return { body: { message: 'updated' } }
    if (c.url.includes('/parcel/track/')) return { body: { tracking: [{ message_en: 'Parcel is received at hub' }, { message_en: 'Parcel delivered' }] } }
    return { status: 404 }
  })
}
const ctxOf = (m: ReturnType<typeof server>, over: Partial<CourierCtx> = {}): CourierCtx => ({ creds, mode: 'sandbox', storeId: '9', ...m.transport, ...over })

describe('redx', () => {
  test('sandbox and live hosts, bearer token header', async () => {
    const m = server()
    await redx.connect(ctxOf(m))
    await redx.connect(ctxOf(m, { mode: 'live' }))
    assert.ok(m.calls[0]!.url.startsWith(BASES.sandbox))
    assert.ok(m.calls[1]!.url.startsWith(BASES.live))
    assert.equal(m.calls[0]!.headers['api-access-token'], `Bearer ${creds.token}`)
  })

  test('books in grams with the area, pickup store and COD as text', async () => {
    const m = server()
    const r = await redx.book(ctxOf(m), input)
    assert.equal(r.consignmentId, '21A427TUHK4R')
    const sent = m.calls.find((c) => c.url.endsWith('/parcel'))!.body
    assert.equal(sent.parcel_weight, 1500)
    assert.equal(sent.cash_collection_amount, '1251')
    assert.equal(sent.delivery_area_id, 1)
    assert.equal(sent.delivery_area, 'Dhanmondi')
    assert.equal(sent.pickup_store_id, 9)
    assert.equal(sent.merchant_invoice_id, 'SN-1')
  })

  test('no matching area: refuses with a clear reason, no call made', async () => {
    const m = server()
    await assert.rejects(redx.book(ctxOf(m), { ...input, location: {} }), /delivery area/)
    assert.equal(m.calls.length, 0)
  })

  test('locate prefers the zone, then the longest area name found in the address', () => {
    assert.equal(pickArea(areas, { city: 'Dhaka', zone: 'Mirpur', text: 'x' })?.id, 2)
    assert.equal(pickArea(areas, { city: 'Dhaka', zone: 'Dhaka Division', text: 'House 5 Dhanmondi' })?.id, 1)
    assert.equal(pickArea(areas, { city: 'Sylhet', zone: '', text: 'nowhere' }), undefined)
  })

  test('cancel sends the update request', async () => {
    const m = server()
    await redx.cancel(ctxOf(m), '21A427TUHK4R', 'customer asked')
    const c = m.calls.find((x) => x.method === 'PATCH')!
    assert.deepEqual(c.body, { entity_type: 'parcel-tracking-id', entity_id: '21A427TUHK4R', update_details: { property_name: 'status', new_value: 'cancelled', reason: 'customer asked' } })
  })

  test('fetchStatus reads the last tracking step', async () => {
    assert.equal((await redx.fetchStatus(ctxOf(server()), 'X')).status, 'delivered')
  })

  test('status mapping', () => {
    assert.equal(mapStatus('Parcel delivered'), 'delivered')
    assert.equal(mapStatus('Parcel is out for delivery'), 'out_for_delivery')
    assert.equal(mapStatus('Parcel is received at hub'), 'in_transit')
    assert.equal(mapStatus('Pickup pending'), 'booked')
    assert.equal(mapStatus('Parcel picked up'), 'picked_up')
    assert.equal(mapStatus('Return received by merchant'), 'returned')
    assert.equal(mapStatus('Parcel cancelled'), 'cancelled')
    assert.equal(mapStatus('On hold'), 'on_hold')
  })

  test('webhook secret header is checked', () => {
    const body = JSON.stringify({ tracking_number: 'T1', status: 'delivered', message_en: 'Parcel delivered', invoice_number: 'SN-1', timestamp: 't' })
    assert.equal(redx.webhook!({ headers: new Headers({ 'x-redx-webhook-secret': 'bad' }), rawBody: body }, 'right-secret').ok, false)
    const ok = redx.webhook!({ headers: new Headers({ 'x-redx-webhook-secret': 'right-secret' }), rawBody: body }, 'right-secret')
    assert.ok(ok.ok && ok.update?.status === 'delivered' && ok.update.reference === 'SN-1')
  })

  test('the token never appears in an error', async () => {
    const m = mockTransport(() => ({ status: 401, body: { message: 'bad jwt.token.value-12345' } }))
    await assert.rejects(redx.connect(ctxOf(m as never)), (e: Error) => !e.message.includes('jwt.token.value-12345'))
  })
})
