import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildBooking, BookingError, dueTaka, canTransition, eventsFor, normalizePhone, request, safeEqual, CourierError } from '../src/index'
import { mockTransport, order } from '../src/testing'

describe('phone', () => {
  test('normalizes Bangladesh mobiles', () => {
    assert.equal(normalizePhone('+8801712345678'), '01712345678')
    assert.equal(normalizePhone('8801712-345678'), '01712345678')
    assert.equal(normalizePhone('1712345678'), '01712345678')
    assert.equal(normalizePhone('02-9999999'), null)
    assert.equal(normalizePhone(''), null)
  })
})

describe('booking', () => {
  test('COD is the due amount, rounded up to whole taka', () => {
    assert.equal(dueTaka(order(1) as never), 1251)
    assert.equal(dueTaka(order(1, { financialStatus: 'paid' }) as never), 0)
    assert.equal(dueTaka(order(1, { financialStatus: 'partially_paid', paidCents: 50_000 }) as never), 751)
  })
  test('builds the parcel from an order', () => {
    const b = buildBooking(order(7) as never, { defaultWeightGrams: 500, referencePrefix: 'SN-' })
    assert.equal(b.reference, 'SN-7')
    assert.equal(b.recipient.phone, '01712345678')
    assert.equal(b.recipient.name, 'Rahim Uddin')
    assert.equal(b.weightKg, 1)
    assert.equal(b.itemCount, 2)
    assert.equal(b.codAmount, 1251)
  })
  test('refuses what a courier cannot take', () => {
    const cfg = { defaultWeightGrams: 500, referencePrefix: 'SN-' }
    assert.throws(() => buildBooking(order(1, { currency: 'USD' }) as never, cfg), BookingError)
    assert.throws(() => buildBooking(order(1, { cancelledAt: '2026-01-01' }) as never, cfg), /cancelled/)
    assert.throws(() => buildBooking(order(1, { fulfillmentStatus: 'fulfilled' }) as never, cfg), /fulfilled/)
    assert.throws(() => buildBooking(order(1, { shippingAddress: { firstName: 'A', address1: 'Somewhere long', phone: '123' } }) as never, cfg), /mobile/)
  })
})

describe('status', () => {
  test('never goes backwards, repeats are ignored', () => {
    assert.equal(canTransition('booked', 'in_transit'), true)
    assert.equal(canTransition('in_transit', 'in_transit'), false)
    assert.equal(canTransition('delivered', 'in_transit'), false)
    assert.equal(canTransition('in_transit', 'booked'), false)
    assert.equal(canTransition('in_transit', 'on_hold'), true)
    assert.equal(canTransition('on_hold', 'delivered'), true)
    assert.equal(canTransition('partial_delivered', 'returned'), true)
  })
  test('maps to fulfilment events, shipped first', () => {
    assert.deepEqual(eventsFor('picked_up'), ['shipped'])
    assert.deepEqual(eventsFor('delivered'), ['shipped', 'delivered'])
    assert.deepEqual(eventsFor('returned'), ['returned'])
    assert.deepEqual(eventsFor('cancelled'), ['cancelled'])
    assert.deepEqual(eventsFor('on_hold'), [])
  })
})

describe('http', () => {
  const base = { creds: { key: 'sekret-key-123' }, mode: 'live' as const }
  test('retries a GET on 503 with backoff, then succeeds', async () => {
    let n = 0
    const m = mockTransport(() => (++n < 3 ? { status: 503 } : { body: { ok: true } }))
    const out = await request(<never>{ ...base, ...m.transport }, 'https://c.test/x')
    assert.deepEqual(out, { ok: true })
    assert.equal(m.calls.length, 3)
    assert.deepEqual(m.sleeps, [500, 1000])
  })
  test('does not retry a booking POST on a 500 (no duplicate parcels)', async () => {
    const m = mockTransport(() => ({ status: 500, body: { message: 'boom' } }))
    await assert.rejects(request(<never>{ ...base, ...m.transport }, 'https://c.test/x', { method: 'POST', body: {} }), CourierError)
    assert.equal(m.calls.length, 1)
  })
  test('retries a POST on 429 and honours the pause', async () => {
    let n = 0
    const m = mockTransport(() => (++n < 2 ? { status: 429 } : { body: { ok: 1 } }))
    await request(<never>{ ...base, ...m.transport }, 'https://c.test/x', { method: 'POST', body: {}, retries: 2 })
    assert.equal(m.calls.length, 2)
  })
  test('never puts a credential in an error', async () => {
    const m = mockTransport(() => ({ status: 401, body: { message: 'bad key sekret-key-123' } }))
    await assert.rejects(request(<never>{ ...base, ...m.transport }, 'https://c.test/x'), (e: Error) => !e.message.includes('sekret-key-123') && e.message.includes('401'))
  })
  test('constant-time compare', () => {
    assert.equal(safeEqual('abc', 'abc'), true)
    assert.equal(safeEqual('abc', 'abd'), false)
    assert.equal(safeEqual('abc', 'abcd'), false)
  })
})
