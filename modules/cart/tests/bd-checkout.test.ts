// SoftoChain checkout for Bangladesh, on the embedded database: phone-first contact (no email needed for a BD order),
// the address picked from the dataset, zone rates quoted in the options and charged on the order, the zone admin,
// and duplicate-order protection.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { shippingZones } from '../src/cart.schema'
import { orders, orderShippingLines } from '@shopnex/orders/schema'
import { customers } from '@shopnex/customers/schema'
import { productVariants } from '@shopnex/catalog/schema'

const { db, eq, SHOP } = fx
const { checkoutService, zoneService, CartError } = await import('../src')
const { inArray } = await import('drizzle-orm')

const refused = (code: string) => (e: unknown) => e instanceof CartError && e.code === code
const RETURN = { returnUrl: 'http://localhost:3000/checkout/return' }
const DHANMONDI = { divisionId: '6', districtId: '47', thanaId: 'd47-dhanmondi', area: 'Dhanmondi' as string | null }
const ANWARA = { divisionId: '1', districtId: '8', thanaId: '72', area: null as string | null }
const bdAddress = (bd = DHANMONDI, phone: string | null = '01712345678') =>
  checkoutService.toMailingAddress({
    firstName: 'Rahim',
    lastName: 'Uddin',
    address1: 'House 12, Road 5',
    city: '',
    countryCode: 'BD',
    phone: phone ?? undefined,
    bd,
  } as never)

async function cleanZones() {
  await db.delete(shippingZones).where(inArray(shippingZones.shopId, [SHOP, fx.OTHER_SHOP]))
}
before(() => fx.prepareDatabase())
beforeEach(async () => {
  await fx.cleanup()
  await cleanZones()
})
after(async () => {
  await fx.cleanup()
  await cleanZones()
})

async function cartWith(quantity = 1, priceCents = 50000) {
  const p = await fx.product({ priceCents })
  const variantId = p.variants[0]!.id
  return { variantId, cart: await fx.cart([{ variantId, quantity }]) }
}
const view = (token: string) => fx.cartService.get(SHOP, token, db)

describe('contact: phone first in Bangladesh', () => {
  test('a BD order needs no email: the customer is found by phone and gets a placeholder email', async () => {
    const { cart } = await cartWith()
    const placed = await checkoutService.complete(SHOP, cart.token, { shippingAddress: bdAddress() }, RETURN, db)
    const [o] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.equal(o?.email, 'p01712345678@phone.invalid')
    assert.equal(o?.phone, '01712345678')
    const [c] = await db.select().from(customers).where(eq(customers.id, o!.customerId!))
    assert.equal(c?.phone, '01712345678')
    // The address was filled from the dataset
    assert.equal(o?.shippingAddress?.province, 'Dhaka')
    assert.equal(o?.shippingAddress?.city, 'Dhaka')
    assert.deepEqual(o?.shippingAddress?.bd, DHANMONDI)
  })

  test('the same phone ordering again is the same customer', async () => {
    const a = await cartWith()
    const b = await cartWith(2)
    const first = await checkoutService.complete(SHOP, a.cart.token, { shippingAddress: bdAddress() }, RETURN, db)
    const second = await checkoutService.complete(
      SHOP,
      b.cart.token,
      { phone: '+880 1712-345678', shippingAddress: bdAddress(DHANMONDI, null) },
      RETURN,
      db,
    )
    const rows = await db.select().from(orders).where(inArray(orders.id, [first.orderId, second.orderId]))
    assert.equal(new Set(rows.map((r) => r.customerId)).size, 1)
  })

  test('a BD order without a phone, or with a wrong one, is refused', async () => {
    const { cart } = await cartWith()
    await assert.rejects(
      checkoutService.complete(SHOP, cart.token, { email: 'a@example.com', shippingAddress: bdAddress(DHANMONDI, null) }, RETURN, db),
      refused('CONTACT_REQUIRED'),
    )
    await assert.rejects(
      checkoutService.complete(SHOP, cart.token, { shippingAddress: bdAddress(DHANMONDI, '0291234567') }, RETURN, db),
      refused('INVALID_PHONE'),
    )
  })

  test('outside Bangladesh the email is still required, and a bad one is refused', async () => {
    const { cart } = await cartWith()
    const fr = checkoutService.toMailingAddress({ lastName: 'B', address1: '1 rue', city: 'Paris', countryCode: 'FR', zip: '75001' })
    await assert.rejects(checkoutService.complete(SHOP, cart.token, { shippingAddress: fr }, RETURN, db), refused('CONTACT_REQUIRED'))
    await assert.rejects(
      checkoutService.complete(SHOP, cart.token, { email: 'not-an-email', shippingAddress: fr }, RETURN, db),
      refused('INVALID_EMAIL'),
    )
  })

  test('a BD buyer who gives an email keeps it', async () => {
    const { cart } = await cartWith()
    const placed = await checkoutService.complete(SHOP, cart.token, { email: 'Rahim@Example.com', shippingAddress: bdAddress() }, RETURN, db)
    const [o] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.equal(o?.email, 'rahim@example.com')
  })

  test('an address whose district is not in its division is refused', async () => {
    const { cart } = await cartWith()
    await assert.rejects(
      checkoutService.complete(SHOP, cart.token, { shippingAddress: bdAddress({ ...DHANMONDI, divisionId: '1' }) }, RETURN, db),
      refused('INVALID_ADDRESS'),
    )
  })
})

describe('shipping zones', () => {
  test('the Bangladesh defaults are created once; the admin can edit and delete', async () => {
    const made = await zoneService.createDefaults(SHOP, db)
    assert.deepEqual(
      made.map((z) => z.name),
      ['Inside Dhaka', 'Dhaka sub-area', 'Outside Dhaka'],
    )
    const again = await zoneService.createDefaults(SHOP, db)
    assert.deepEqual(again.map((z) => z.id), made.map((z) => z.id))
    const outside = made[2]!
    const edited = await zoneService.update(SHOP, outside.id, { priceCents: 13000, districtIds: ['8', 'nope'] }, db)
    assert.deepEqual([edited?.priceCents, edited?.districtIds], [13000, ['8']])
    await zoneService.remove(SHOP, outside.id, db)
    assert.equal((await zoneService.list(SHOP, {}, db)).length, 2)
  })

  test('the options offer the zone’s rate with its estimate, and the order is charged that rate', async () => {
    await zoneService.createDefaults(SHOP, db)
    const { cart } = await cartWith(1, 50000)
    const options = await checkoutService.options(SHOP, 50000, db, {
      cart: await view(cart.token),
      address: { countryCode: 'BD', bd: ANWARA } as never,
    })
    assert.equal(options.shippingRates.length, 1)
    const rate = options.shippingRates[0]!
    assert.equal(rate.title, 'Outside Dhaka')
    assert.equal(rate.priceCents, 12000)
    assert.equal(options.shippingNote?.estimate, 'Delivery in 3–5 days')

    const placed = await checkoutService.complete(
      SHOP,
      cart.token,
      { shippingAddress: bdAddress(ANWARA), shippingRateId: rate.id },
      RETURN,
      db,
    )
    const [o] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.deepEqual([o?.shippingCents, o?.totalCents], [12000, 62000])
    const [line] = await db.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, placed.orderId))
    assert.equal(line?.title, 'Outside Dhaka')
  })

  test('weight tiers use the variants’ weights; the free-shipping threshold and the gap', async () => {
    await zoneService.create(
      SHOP,
      {
        name: 'Inside Dhaka',
        thanaIds: ['d47-dhanmondi'],
        priceCents: 6000,
        weightTiers: [{ upToGrams: 1000, priceCents: 6000 }],
        extraPerKgCents: 1500,
        freeAboveCents: 300000,
      },
      db,
    )
    const { cart, variantId } = await cartWith(3, 50000)
    await db.update(productVariants).set({ weightGrams: 800 }).where(eq(productVariants.id, variantId))
    const quoted = await zoneService.quote(
      SHOP,
      { districtId: '47', thanaId: 'd47-dhanmondi' },
      { subtotalCents: 150000, lines: [{ variantId, quantity: 3 }] },
      db,
    )
    // 2.4 kg: ৳60 for the first kg, then 2 started kg at ৳15
    assert.equal(quoted?.priceCents, 6000 + 2 * 1500)
    assert.equal(quoted?.freeShippingGapCents, 150000)
    const free = await zoneService.quote(
      SHOP,
      { thanaId: 'd47-dhanmondi' },
      { subtotalCents: 300000, lines: [{ variantId, quantity: 3 }] },
      db,
    )
    assert.deepEqual([free?.priceCents, free?.free], [0, true])
    assert.ok(cart)
  })

  test('a zone rate id that does not cover the address is refused', async () => {
    const [inside] = await zoneService.createDefaults(SHOP, db)
    const { cart } = await cartWith()
    await assert.rejects(
      checkoutService.complete(
        SHOP,
        cart.token,
        { shippingAddress: bdAddress(ANWARA), shippingRateId: zoneService.zoneRateId(inside!.id) },
        RETURN,
        db,
      ),
      (e: unknown) => e instanceof CartError,
    )
  })
})

describe('duplicate orders', () => {
  test('the same phone and items again within minutes is refused, and passes once confirmed', async () => {
    const a = await cartWith(2)
    const first = await checkoutService.complete(SHOP, a.cart.token, { shippingAddress: bdAddress() }, RETURN, db)
    const [firstOrder] = await db.select().from(orders).where(eq(orders.id, first.orderId))

    // A second tab: its own cart with the same lines
    const b = await fx.cart([{ variantId: a.variantId, quantity: 2 }])
    await assert.rejects(
      checkoutService.complete(SHOP, b.token, { shippingAddress: bdAddress() }, RETURN, db),
      (e: unknown) =>
        e instanceof CartError && e.code === 'DUPLICATE_ORDER' && e.data?.orderNumber === firstOrder!.orderNumber,
    )
    const again = await checkoutService.complete(SHOP, b.token, { shippingAddress: bdAddress(), allowDuplicate: true }, RETURN, db)
    assert.notEqual(again.orderId, first.orderId)
  })

  test('different items, a different phone, or a cancelled first order are not duplicates', async () => {
    const a = await cartWith(1)
    const first = await checkoutService.complete(SHOP, a.cart.token, { shippingAddress: bdAddress() }, RETURN, db)
    const moreOfIt = await fx.cart([{ variantId: a.variantId, quantity: 3 }])
    await checkoutService.complete(SHOP, moreOfIt.token, { shippingAddress: bdAddress() }, RETURN, db)
    const otherPhone = await fx.cart([{ variantId: a.variantId, quantity: 1 }])
    await checkoutService.complete(SHOP, otherPhone.token, { shippingAddress: bdAddress(DHANMONDI, '01812345678') }, RETURN, db)

    await db.update(orders).set({ cancelledAt: new Date() }).where(eq(orders.id, first.orderId))
    const afterCancel = await fx.cart([{ variantId: a.variantId, quantity: 1 }])
    await checkoutService.complete(SHOP, afterCancel.token, { shippingAddress: bdAddress() }, RETURN, db)
  })

  test('two simultaneous attempts place one order', async () => {
    const a = await cartWith(1)
    const b = await fx.cart([{ variantId: a.variantId, quantity: 1 }])
    const results = await Promise.allSettled([
      checkoutService.complete(SHOP, a.cart.token, { shippingAddress: bdAddress() }, RETURN, db),
      checkoutService.complete(SHOP, b.token, { shippingAddress: bdAddress() }, RETURN, db),
    ])
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    assert.ok(refused('DUPLICATE_ORDER')(rejected.reason))
  })
})
