import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { BookingInput, CourierCtx } from '@shopnex/courier-kit'
import { harness, mockTransport, order } from '@shopnex/courier-kit/testing'
import { mapStatus, paperfly } from '../src/adapter'
import { migrationsFolder } from '../src/migrations'
import { SCHEMA } from '../src/schema'

const creds = { baseUrl: 'https://api.paperfly.test/v1', username: 'mer', password: 'pw-paper-1', apiKey: 'key-paper-1', merchantCode: 'M1' }
const input: BookingInput = {
  orderId: 'o1',
  orderNumber: 1,
  reference: 'SN-1',
  recipient: { name: 'Rahim Uddin', phone: '01712345678', address: 'House 5', city: 'Dhaka', zone: 'Dhanmondi', zip: '1209' },
  codAmount: 500,
  weightKg: 0.5,
  itemCount: 1,
  valueAmount: 500,
  description: 'Mug',
  note: '',
  location: {},
}

describe('paperfly (unverified)', () => {
  test('is flagged unverified and opt-in only', () => {
    assert.equal(paperfly.verified, false)
    assert.equal(paperfly.requiresOptIn, true)
    assert.equal(paperfly.capabilities.webhook, false)
  })

  test('refuses an address that is not https, before any call', async () => {
    const m = mockTransport(() => ({ body: {} }))
    const ctx: CourierCtx = { creds: { ...creds, baseUrl: 'http://x.test' }, mode: 'live', ...m.transport }
    await assert.rejects(paperfly.book(ctx, input), /https/)
    assert.equal(m.calls.length, 0)
  })

  test('books with the configured address and returns the tracking number', async () => {
    const m = mockTransport(() => ({ body: { tracking_number: 'PF123' } }))
    const r = await paperfly.book({ creds, mode: 'live', ...m.transport }, input)
    assert.equal(r.consignmentId, 'PF123')
    assert.ok(m.calls[0]!.url.startsWith('https://api.paperfly.test/v1'))
    assert.equal(m.calls[0]!.body.merOrderRef, 'SN-1')
    assert.match(m.calls[0]!.headers.authorization!, /^Basic /)
  })

  test('status mapping', () => {
    assert.equal(mapStatus('Delivered'), 'delivered')
    assert.equal(mapStatus('Out for delivery'), 'out_for_delivery')
    assert.equal(mapStatus('Returned to merchant'), 'returned')
    assert.equal(mapStatus('Something new'), 'booked')
  })

  test('the service will not book until the merchant opts in', async () => {
    const m = mockTransport((c) => (c.url.endsWith('/order') ? { body: { tracking_number: 'PF9' } } : { body: {} }))
    const h = await harness({ adapter: paperfly, schema: SCHEMA, migrationsFolder, transport: m.transport, orders: [order(1)] })
    await h.service.connect(h.shop, creds, 'live')
    await assert.rejects(h.service.book(h.shop, 'o1'), /untested/)
    assert.equal(m.calls.some((c) => c.url.endsWith('/order')), false)
    await h.service.updateSettings(h.shop, { acceptUnverified: true })
    const row = await h.service.book(h.shop, 'o1')
    assert.equal(row.consignmentId, 'PF9')
  })
})
