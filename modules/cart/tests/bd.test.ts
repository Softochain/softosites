// Bangladesh checkout rules that need no database: mobile numbers, the address dataset, and the zone rate engine
// (which zone covers an address, its price by weight, the free-shipping threshold and the delivery estimate).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  bdAddressFields,
  bdDistricts,
  bdDivisions,
  bdMobile,
  bdMobileE164,
  bdThanas,
  checkBdAddress,
  defaultBdZones,
  deliveryEstimate,
  isPlaceholderEmail,
  matchZone,
  parcelWeight,
  placeholderEmail,
  quoteAddress,
  quoteZone,
  searchBd,
  thanasOf,
  zonePrice,
  type ZoneRule,
} from '../src/bd'

describe('BD mobile numbers', () => {
  test('the forms buyers type become 01XXXXXXXXX', () => {
    for (const raw of [
      '01712345678',
      '+8801712345678',
      '8801712345678',
      '+88 017-1234-5678',
      '(017) 1234 5678',
      '০১৭১২৩৪৫৬৭৮',
    ])
      assert.equal(bdMobile(raw), '01712345678', raw)
  })

  test('every operator prefix 013–019 is accepted', () => {
    for (const p of ['013', '014', '015', '016', '017', '018', '019']) assert.equal(bdMobile(`${p}12345678`), `${p}12345678`)
  })

  test('landlines, short, long and foreign numbers are refused', () => {
    for (const raw of ['', null, undefined, '0171234567', '017123456789', '01212345678', '0291234567', '+14155550100', 'abc'])
      assert.equal(bdMobile(raw as string), null, String(raw))
  })

  test('E.164 and the placeholder email for buyers without one', () => {
    assert.equal(bdMobileE164('01712345678'), '+8801712345678')
    assert.equal(placeholderEmail('01712345678'), 'p01712345678@phone.invalid')
    assert.ok(isPlaceholderEmail('p01712345678@phone.invalid'))
    assert.ok(!isPlaceholderEmail('ada@example.com'))
  })
})

describe('BD address dataset', () => {
  test('8 divisions, 64 districts, every thana in a known district', () => {
    assert.equal(bdDivisions.length, 8)
    assert.equal(bdDistricts.length, 64)
    const districtIds = new Set(bdDistricts.map((d) => d.id))
    assert.ok(bdThanas.length > 490)
    assert.ok(bdThanas.every((t) => districtIds.has(t.districtId)))
  })

  test('search finds by English or Bangla name, prefix matches first', () => {
    assert.equal(searchBd(bdDistricts, 'chatt', 5)[0]?.name, 'Chattogram')
    assert.equal(searchBd(bdDistricts, 'ঢাকা', 5)[0]?.id, '47')
  })

  test('an address must hang together: division → district → thana', () => {
    assert.equal(checkBdAddress({ divisionId: '6', districtId: '47', thanaId: 'd47-dhanmondi', area: null }), null)
    assert.equal(checkBdAddress({ divisionId: '1', districtId: '47', thanaId: null, area: null })?.field, 'district')
    assert.equal(checkBdAddress({ divisionId: '6', districtId: '47', thanaId: '72', area: null })?.field, 'thana')
    assert.equal(checkBdAddress({ divisionId: 'x', districtId: '47', thanaId: null, area: null })?.field, 'division')
  })

  test('the address fields orders already have are filled from it', () => {
    const f = bdAddressFields({ divisionId: '6', districtId: '47', thanaId: 'd47-dhanmondi', area: null })
    assert.equal(f.countryCode, 'BD')
    assert.equal(f.province, 'Dhaka')
    assert.equal(f.city, 'Dhaka')
  })
})

const zone = (patch: Partial<ZoneRule>): ZoneRule => ({
  id: patch.name ?? 'z',
  name: 'z',
  districtIds: [],
  thanaIds: [],
  fallback: false,
  priceCents: 10000,
  weightTiers: [],
  extraPerKgCents: 0,
  freeAboveCents: null,
  minDays: null,
  maxDays: null,
  estimateText: null,
  active: true,
  position: 0,
  ...patch,
})

describe('zone matching', () => {
  const zones = [
    zone({ name: 'outside', fallback: true, position: 2 }),
    zone({ name: 'district', districtIds: ['47'], position: 1 }),
    zone({ name: 'thana', thanaIds: ['d47-dhanmondi'], position: 3 }),
    zone({ name: 'off', districtIds: ['8'], active: false }),
  ]
  test('thana beats district beats fallback', () => {
    assert.equal(matchZone(zones, { districtId: '47', thanaId: 'd47-dhanmondi' })?.name, 'thana')
    assert.equal(matchZone(zones, { districtId: '47', thanaId: '366' })?.name, 'district')
    assert.equal(matchZone(zones, { districtId: '41', thanaId: null })?.name, 'outside')
  })
  test('the district is inferred from the thana; inactive zones never match', () => {
    assert.equal(matchZone(zones, { thanaId: '366' })?.name, 'district')
    assert.equal(matchZone(zones, { districtId: '8' })?.name, 'outside')
  })
  test('no fallback and no match: no zone', () => {
    assert.equal(matchZone([zones[1]!], { districtId: '8' }), null)
  })
})

describe('zone rates', () => {
  const tiered = zone({
    priceCents: 6000,
    weightTiers: [
      { upToGrams: 2000, priceCents: 8000 },
      { upToGrams: 1000, priceCents: 6000 },
    ],
    extraPerKgCents: 1500,
  })
  test('weight tiers, then per started kg past the last one', () => {
    assert.equal(zonePrice(tiered, 400), 6000)
    assert.equal(zonePrice(tiered, 1000), 6000)
    assert.equal(zonePrice(tiered, 1001), 8000)
    assert.equal(zonePrice(tiered, 2001), 9500)
    assert.equal(zonePrice(tiered, 4500), 8000 + 3 * 1500)
  })
  test('unknown weight or no tiers: the flat price', () => {
    assert.equal(zonePrice(tiered, null), 6000)
    assert.equal(zonePrice(zone({ priceCents: 12000 }), 9000), 12000)
  })
  test('parcel weight is unknown when any line is', () => {
    assert.equal(parcelWeight([{ weightGrams: 300, quantity: 2 }, { weightGrams: 100, quantity: 1 }]), 700)
    assert.equal(parcelWeight([{ weightGrams: 300, quantity: 2 }, { weightGrams: null, quantity: 1 }]), null)
  })
  test('free above the threshold, and how much is left to spend below it', () => {
    const z = zone({ priceCents: 6000, freeAboveCents: 200000 })
    assert.deepEqual(
      [quoteZone(z, { subtotalCents: 150000, weightGrams: null }).priceCents, quoteZone(z, { subtotalCents: 150000, weightGrams: null }).freeShippingGapCents],
      [6000, 50000],
    )
    const free = quoteZone(z, { subtotalCents: 200000, weightGrams: null })
    assert.deepEqual([free.priceCents, free.basePriceCents, free.free, free.freeShippingGapCents], [0, 6000, true, null])
  })
  test('delivery estimate text', () => {
    assert.equal(deliveryEstimate({ minDays: 0, maxDays: 0, estimateText: null }), 'Same-day delivery')
    assert.equal(deliveryEstimate({ minDays: 1, maxDays: 1, estimateText: null }), 'Delivery in 1 day')
    assert.equal(deliveryEstimate({ minDays: 3, maxDays: 5, estimateText: null }), 'Delivery in 3–5 days')
    assert.equal(deliveryEstimate({ minDays: 1, maxDays: 2, estimateText: ' Same day before 2pm ' }), 'Same day before 2pm')
    assert.equal(deliveryEstimate({ minDays: null, maxDays: null, estimateText: null }), null)
  })
})

describe('the Bangladesh default zones', () => {
  const zones = defaultBdZones().map((z, i) => ({ ...z, id: `z${i}` }))
  const at = (address: { districtId?: string; thanaId?: string }) =>
    quoteAddress(zones, address, { subtotalCents: 100000, weightGrams: 500 })
  test('Dhaka city, Dhaka sub-areas and outside Dhaka', () => {
    const metro = thanasOf('47').find((t) => t.metro)!
    assert.equal(at({ districtId: '47', thanaId: metro.id })?.name, 'Inside Dhaka')
    assert.equal(at({ districtId: '47', thanaId: '366' })?.name, 'Dhaka sub-area')
    assert.equal(at({ districtId: '41' })?.name, 'Dhaka sub-area')
    assert.equal(at({ districtId: '8', thanaId: '72' })?.name, 'Outside Dhaka')
  })
  test('the common prices: ৳60 inside Dhaka, ৳120 outside, with estimates', () => {
    const inside = at({ districtId: '47', thanaId: 'd47-dhanmondi' })!
    const outside = at({ districtId: '8' })!
    assert.deepEqual([inside.priceCents, outside.priceCents], [6000, 12000])
    assert.ok(inside.estimate && outside.estimate)
  })
})
