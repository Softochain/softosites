// SoftoChain order lifecycle (WS-3): shipping part of an order, the courier bringing a parcel back (RTO), cancelling only before
// anything shipped, refunding items with their stock, editing an order and its totals, tags, notes and risk with the list filters,
// the low-stock alert and shipping many orders at once.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { fulfillments, orderEvents, orderItems, orderRefunds, orders } from '../src/orders.schema'
import { productVariants } from '@shopnex/catalog/schema'
import { shops } from '@shopnex/core/schema'

const { db, eq, orderService, SHOP } = fx
const { OrderError, orderOps, orderEvent, inventoryLow } = await import('../src')

const refused = (code: string, message?: RegExp) => (e: unknown) =>
  e instanceof OrderError && e.code === code && (!message || message.test(e.message))
const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!
const linesOf = async (id: string) => {
  const rows = await db.select().from(orderItems).where(eq(orderItems.orderId, id))
  return new Map(rows.map((r) => [r.id, r]))
}
const shipmentsOf = (id: string) =>
  db.select().from(fulfillments).where(eq(fulfillments.orderId, id)).orderBy(fulfillments.createdAt)
const timeline = (id: string) =>
  db.select().from(orderEvents).where(eq(orderEvents.orderId, id)).orderBy(orderEvents.createdAt)
const stockOf = async (variantId: string) =>
  (await db.select().from(productVariants).where(eq(productVariants.id, variantId)))[0]!.inventoryQuantity
/** A product with one tracked variant; returns the variant id */
const stocked = async (priceCents: number, inventoryQuantity: number | null = 10) =>
  (await fx.product({ variants: [{ priceCents, inventoryQuantity }] })).variants[0]!.id

/** An order for two tracked products: A (1000 × 3) and B (500 × 2) */
async function twoLines(patch: Partial<Parameters<typeof orderService.create>[1]> = {}) {
  const a = await stocked(1000)
  const b = await stocked(500)
  const o = await orderService.create(
    SHOP,
    {
      email: `buyer-${fx.unique()}@example.test`,
      items: [
        { variantId: a, quantity: 3 },
        { variantId: b, quantity: 2 },
      ],
      ...patch,
    },
    db,
  )
  const lineA = o.items.find((i) => i.variantId === a)!
  const lineB = o.items.find((i) => i.variantId === b)!
  return { o, a, b, lineA, lineB }
}

const seen: string[] = []
orderEvent.on('test.ws3', (_conn, { event, load }) => {
  void load
  seen.push(event)
})
const alerts: { variantId: string; inventoryQuantity: number; threshold: number }[] = []
inventoryLow.on('test.ws3', (_conn, alert) => void alerts.push(alert))

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(async () => {
  await fx.cleanup()
  await db.update(shops).set({ metadata: null }).where(eq(shops.id, SHOP))
  seen.length = 0
  alerts.length = 0
})
after(async () => {
  await fx.cleanup()
  await db.update(shops).set({ metadata: null }).where(eq(shops.id, SHOP))
})

describe('partial fulfilment', () => {
  test('shipping part of one line: partially fulfilled, the shipped quantity and the shipment’s lines kept, order.partially_fulfilled', async () => {
    const { o, lineA, lineB } = await twoLines()
    seen.length = 0
    const sent = await fx.hook(['order.partially_fulfilled', 'order.fulfilled'])
    const shipped = await orderService.fulfill(SHOP, o.id, db, {
      trackingNumber: 'PTH-1',
      lines: [{ orderItemId: lineA.id, quantity: 2 }],
    })
    assert.equal(shipped.fulfillmentStatus, 'partially_fulfilled')
    const lines = await linesOf(o.id)
    assert.deepEqual([lines.get(lineA.id)!.fulfilledQuantity, lines.get(lineB.id)!.fulfilledQuantity], [2, 0])
    const [f] = await shipmentsOf(o.id)
    assert.deepEqual(f!.lines, [{ orderItemId: lineA.id, quantity: 2 }])
    assert.equal(f!.trackingNumber, 'PTH-1')
    assert.deepEqual(seen, ['order.partially_fulfilled'])
    assert.deepEqual(
      (await sent()).map((d) => d.topic),
      ['order.partially_fulfilled'],
    )
    const [event] = (await timeline(o.id)).filter((e) => e.kind === 'fulfilled')
    assert.match(event!.message, /Shipped 2 items \(tracking PTH-1\)/)
  })

  test('the same line named twice is added up', async () => {
    const { o, lineA } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db, {
      lines: [
        { orderItemId: lineA.id, quantity: 1 },
        { orderItemId: lineA.id, quantity: 1 },
      ],
    })
    assert.equal((await linesOf(o.id)).get(lineA.id)!.fulfilledQuantity, 2)
    assert.deepEqual((await shipmentsOf(o.id))[0]!.lines, [{ orderItemId: lineA.id, quantity: 2 }])
  })

  test('shipping the rest without lines takes everything left in a second shipment and the order is fulfilled', async () => {
    const { o, lineA, lineB } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 2 }] })
    seen.length = 0
    const done = await orderService.fulfill(SHOP, o.id, db)
    assert.equal(done.fulfillmentStatus, 'fulfilled')
    const lines = await linesOf(o.id)
    assert.deepEqual([lines.get(lineA.id)!.fulfilledQuantity, lines.get(lineB.id)!.fulfilledQuantity], [3, 2])
    const shipments = await shipmentsOf(o.id)
    assert.equal(shipments.length, 2)
    assert.deepEqual(
      [...shipments[1]!.lines].sort((x, y) => x.quantity - y.quantity),
      [
        { orderItemId: lineA.id, quantity: 1 },
        { orderItemId: lineB.id, quantity: 2 },
      ].sort((x, y) => x.quantity - y.quantity),
    )
    assert.deepEqual(seen, ['order.fulfilled'])
  })

  test('more than is left to ship is refused and nothing changes', async () => {
    const { o, lineA } = await twoLines()
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 4 }] }),
      (e: unknown) =>
        e instanceof OrderError &&
        e.code === 'INVALID_STATUS_TRANSITION' &&
        /Only 3 of/.test(e.message) &&
        e.data?.fulfillable === 3,
    )
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 2 }] })
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 2 }] }),
      refused('INVALID_STATUS_TRANSITION', /Only 1 of/),
    )
    assert.equal((await linesOf(o.id)).get(lineA.id)!.fulfilledQuantity, 2)
    assert.equal((await shipmentsOf(o.id)).length, 1)
  })

  test('a quantity below 1 and a line from another order are refused', async () => {
    const { o, lineA } = await twoLines()
    const other = await fx.place()
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 0 }] }),
      refused('INVALID_STATUS_TRANSITION'),
    )
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: other.items[0]!.id, quantity: 1 }] }),
      refused('ORDER_NOT_FOUND'),
    )
  })

  test('a fully fulfilled order is refused: "Order is already fulfilled"', async () => {
    const { o, lineA } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db)
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db),
      refused('INVALID_STATUS_TRANSITION', /^Order is already fulfilled$/),
    )
    await assert.rejects(
      orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 1 }] }),
      refused('INVALID_STATUS_TRANSITION', /^Order is already fulfilled$/),
    )
  })
})

describe('the courier brings a shipment back (RTO)', () => {
  test('its units go back into stock and count as unshipped, the order is unfulfilled again, returnedAt is set, order.returned', async () => {
    const { o, a, b, lineA } = await twoLines()
    assert.deepEqual([await stockOf(a), await stockOf(b)], [7, 8])
    await orderService.fulfill(SHOP, o.id, db)
    const sent = await fx.hook(['order.returned'])
    seen.length = 0
    const back = await orderService.markReturned(SHOP, o.id, db, { reason: 'refused at door' })
    assert.equal(back.fulfillmentStatus, 'unfulfilled')
    assert.deepEqual([await stockOf(a), await stockOf(b)], [10, 10])
    assert.deepEqual(
      [...(await linesOf(o.id)).values()].map((l) => l.fulfilledQuantity),
      [0, 0],
    )
    const [f] = await shipmentsOf(o.id)
    assert.ok(f!.returnedAt instanceof Date)
    assert.deepEqual(seen, ['order.returned'])
    assert.deepEqual(
      (await sent()).map((d) => [d.topic, d.data.id]),
      [['order.returned', o.id]],
    )
    const [event] = (await timeline(o.id)).filter((e) => e.kind === 'returned')
    assert.match(event!.message, /refused at door \(restocked\)/)
    // The units can ship again
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 3 }] })
    assert.equal((await linesOf(o.id)).get(lineA.id)!.fulfilledQuantity, 3)
  })

  test('only the returned shipment’s lines come back: a partly shipped order stays partly fulfilled', async () => {
    const { o, a, b, lineA, lineB } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 1 }] })
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineB.id, quantity: 2 }] })
    const [first] = await shipmentsOf(o.id)
    const back = await orderService.markReturned(SHOP, o.id, db, { fulfillmentId: first!.id })
    assert.equal(back.fulfillmentStatus, 'partially_fulfilled')
    const lines = await linesOf(o.id)
    assert.deepEqual([lines.get(lineA.id)!.fulfilledQuantity, lines.get(lineB.id)!.fulfilledQuantity], [0, 2])
    assert.deepEqual([await stockOf(a), await stockOf(b)], [8, 8])
  })

  test('restock false leaves the stock taken; a second report changes nothing', async () => {
    const { o, a } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db)
    await orderService.markReturned(SHOP, o.id, db, { restock: false })
    assert.equal(await stockOf(a), 7)
    const [f] = await shipmentsOf(o.id)
    seen.length = 0
    await orderService.markReturned(SHOP, o.id, db, { fulfillmentId: f!.id })
    assert.equal(await stockOf(a), 7)
    assert.deepEqual(seen, [])
  })

  test('a delivered shipment is refused (it needs a return); an unshipped order is refused', async () => {
    const { o, a } = await twoLines()
    await assert.rejects(orderService.markReturned(SHOP, o.id, db), refused('INVALID_STATUS_TRANSITION'))
    await orderService.fulfill(SHOP, o.id, db)
    await orderService.markDelivered(SHOP, o.id, db)
    await assert.rejects(
      orderService.markReturned(SHOP, o.id, db),
      refused('INVALID_STATUS_TRANSITION', /delivered: create a return/),
    )
    assert.equal(await stockOf(a), 7)
    assert.equal((await row(o.id)).fulfillmentStatus, 'fulfilled')
  })

  test('markDelivered refuses a shipment that came back', async () => {
    const { o } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db)
    const [f] = await shipmentsOf(o.id)
    await orderService.markReturned(SHOP, o.id, db)
    await assert.rejects(
      orderService.markDelivered(SHOP, o.id, db, { fulfillmentId: f!.id }),
      refused('INVALID_STATUS_TRANSITION', /came back undelivered/),
    )
    // Without naming it: the order has nothing shipped any more
    await assert.rejects(orderService.markDelivered(SHOP, o.id, db), refused('INVALID_STATUS_TRANSITION'))
    assert.equal((await shipmentsOf(o.id))[0]!.deliveredAt, null)
  })
})

describe('cancelling (SoftoChain rule)', () => {
  test('refused once anything shipped, even part of one line; nothing changes', async () => {
    const { o, a, lineA } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 1 }] })
    await assert.rejects(
      orderService.cancel(SHOP, o.id, { reason: 'customer', restock: true }, db),
      refused('INVALID_STATUS_TRANSITION', /can't be cancelled/),
    )
    assert.equal((await row(o.id)).cancelledAt, null)
    assert.equal(await stockOf(a), 7)
  })

  test('allowed before shipping, and again once the courier brought everything back', async () => {
    const before = await twoLines()
    const c = await orderService.cancel(SHOP, before.o.id, { reason: 'customer', restock: true }, db)
    assert.ok(c.cancelledAt instanceof Date)
    assert.equal(await stockOf(before.a), 10)

    const { o, a } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db)
    await orderService.markReturned(SHOP, o.id, db, { restock: false })
    const cancelled = await orderService.cancel(SHOP, o.id, { reason: 'other', restock: true }, db)
    assert.ok(cancelled.cancelledAt instanceof Date)
    assert.equal(await stockOf(a), 10)
  })
})

describe('refunding items', () => {
  const refundsOf = (id: string) => db.select().from(orderRefunds).where(eq(orderRefunds.orderId, id))

  test('a line with restock: stock back, refundedQuantity, an order_refunds row, worth the line’s value', async () => {
    const { o, a, b, lineA } = await twoLines()
    await orderService.markAsPaid(SHOP, o.id, db)
    seen.length = 0
    const r = await orderService.refund(
      SHOP,
      o.id,
      { lines: [{ orderItemId: lineA.id, quantity: 2, restock: true }] },
      db,
    )
    assert.equal(r.financialStatus, 'partially_refunded')
    assert.deepEqual([await stockOf(a), await stockOf(b)], [9, 8])
    const line = (await linesOf(o.id)).get(lineA.id)!
    assert.deepEqual([line.refundedQuantity, line.cancelledQuantity], [2, 2])
    const [refund] = await refundsOf(o.id)
    assert.deepEqual(
      [refund!.amountCents, refund!.lines],
      [2000, [{ orderItemId: lineA.id, quantity: 2, restock: true }]],
    )
    assert.deepEqual(seen, ['order.refunded'])
    // An unshipped refunded unit is gone from what ships
    await orderService.fulfill(SHOP, o.id, db)
    assert.equal((await linesOf(o.id)).get(lineA.id)!.fulfilledQuantity, 1)
  })

  test('restock false leaves the stock taken', async () => {
    const { o, a, lineA } = await twoLines()
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: false }] }, db)
    assert.equal(await stockOf(a), 7)
    assert.equal((await linesOf(o.id)).get(lineA.id)!.refundedQuantity, 1)
  })

  test('the value is net of the line’s discount', async () => {
    const d = await fx.discount({ type: 'percentage', value: 10 })
    const { o, lineA } = await twoLines({ discountCode: d.code })
    assert.equal(lineA.discountCents, 300)
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: false }] }, db)
    assert.deepEqual(
      (await refundsOf(o.id)).map((r) => r.amountCents),
      [900],
    )
  })

  test('the value includes the line’s tax when tax is added on top', async () => {
    await fx.taxRate()
    const { o, lineA } = await twoLines({ shippingAddress: fx.address })
    assert.equal(o.taxCents, 800)
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: false }] }, db)
    assert.deepEqual(
      (await refundsOf(o.id)).map((r) => r.amountCents),
      [1200],
    )
  })

  test('the tax share stays right when the order has untaxed shipping', async () => {
    await fx.taxRate()
    const { o, lineA } = await twoLines({
      shippingAddress: fx.address,
      shipping: { title: 'Standard', code: null, priceCents: 1000, freeAboveCents: null },
    })
    // 4000 of products, 1000 of shipping (not taxed), 800 of tax
    assert.deepEqual([o.taxCents, o.totalCents], [800, 5800])
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: false }] }, db)
    assert.deepEqual(
      (await refundsOf(o.id)).map((r) => r.amountCents),
      [1200],
    )
  })

  test('when tax is included in prices the value is the price paid', async () => {
    await fx.taxRate()
    await db.update(shops).set({ taxesIncluded: true }).where(eq(shops.id, SHOP))
    const { o, lineA } = await twoLines({ shippingAddress: fx.address })
    assert.equal(o.totalCents, 4000)
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: false }] }, db)
    assert.deepEqual(
      (await refundsOf(o.id)).map((r) => r.amountCents),
      [1000],
    )
  })

  test('the value is capped at the money left', async () => {
    const { o, lineA } = await twoLines()
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { amountCents: 3500 }, db)
    const r = await orderService.refund(
      SHOP,
      o.id,
      { lines: [{ orderItemId: lineA.id, quantity: 2, restock: false }] },
      db,
    )
    assert.equal(r.financialStatus, 'refunded')
    assert.deepEqual(
      (await refundsOf(o.id)).map((x) => x.amountCents).sort((x, y) => x - y),
      [500, 3500],
    )
  })

  test('amount 0 with lines takes the items off without money, also on an unpaid (COD) order', async () => {
    const { o, a, lineA, lineB } = await twoLines({ cod: true })
    seen.length = 0
    const r = await orderService.refund(
      SHOP,
      o.id,
      { amountCents: 0, lines: [{ orderItemId: lineB.id, quantity: 2, restock: true }] },
      db,
    )
    assert.equal(r.financialStatus, 'pending')
    assert.deepEqual(
      (await refundsOf(o.id)).map((x) => x.amountCents),
      [0],
    )
    assert.equal((await linesOf(o.id)).get(lineB.id)!.refundedQuantity, 2)
    assert.deepEqual(seen, [], 'no refund email for no money')
    // Omitting the amount on an unpaid order is also 0
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineA.id, quantity: 1, restock: true }] }, db)
    assert.equal(await stockOf(a), 8)
    // The order ships only what is left
    await orderService.fulfill(SHOP, o.id, db)
    assert.equal((await row(o.id)).fulfillmentStatus, 'fulfilled')
  })

  test('more units than are left to refund are refused', async () => {
    const { o, lineB } = await twoLines()
    await orderService.markAsPaid(SHOP, o.id, db)
    await orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineB.id, quantity: 1, restock: false }] }, db)
    await assert.rejects(
      orderService.refund(SHOP, o.id, { lines: [{ orderItemId: lineB.id, quantity: 2, restock: false }] }, db),
      refused('INVALID_REFUND', /Only 1 of/),
    )
  })
})

describe('editing an order', () => {
  test('changing a quantity, adding a variant and replacing shipping work the totals out again, with stock and the timeline', async () => {
    await fx.taxRate()
    const { o, a, lineA, lineB } = await twoLines({
      shippingAddress: fx.address,
      shipping: { title: 'Standard', code: null, priceCents: 500, freeAboveCents: null },
    })
    assert.deepEqual([o.subtotalCents, o.taxCents, o.totalCents], [4000, 800, 5300])
    const c = await stocked(300, 5)
    const edited = await orderOps.edit(
      SHOP,
      o.id,
      {
        quantities: [
          { orderItemId: lineA.id, quantity: 1 },
          { orderItemId: lineB.id, quantity: 3 },
        ],
        add: [{ variantId: c, quantity: 2 }],
        shipping: { title: 'Express', priceCents: 900 },
        reason: 'phone call',
      },
      db,
    )
    // 1×1000 + 3×500 + 2×300 = 3100; tax 20% on products = 620; shipping 900
    assert.deepEqual(
      [edited.subtotalCents, edited.shippingCents, edited.discountCents, edited.taxCents, edited.totalCents],
      [3100, 900, 0, 620, 3100 + 900 + 620],
    )
    assert.deepEqual(
      edited.taxLines.map((t) => [t.ratePercent, t.amountCents]),
      [[20, 620]],
    )
    // A gave 2 back, B took 1 more, C took 2
    assert.deepEqual([await stockOf(a), await stockOf(c)], [9, 3])
    const lines = [...(await linesOf(o.id)).values()]
    assert.equal(lines.length, 3)
    const [event] = (await timeline(o.id)).filter((e) => e.kind === 'edited')
    assert.equal(event!.message, 'Order edited: phone call')
    const data = event!.data as { changes: string[]; totalBeforeCents: number; totalAfterCents: number }
    assert.equal(data.changes.length, 4)
    assert.ok(data.changes.some((s) => /quantity 3 → 1/.test(s)))
    assert.ok(data.changes.some((s) => /^Added 2 × /.test(s)))
    assert.ok(data.changes.some((s) => /^Shipping: .* → Express/.test(s)))
    assert.deepEqual([data.totalBeforeCents, data.totalAfterCents], [5300, 4620])
    const full = (await orderService.getById(SHOP, o.id, db))!
    assert.deepEqual(
      full.shippingLines.map((s) => [s.title, s.priceCents]),
      [['Express', 900]],
    )
  })

  test('a line keeps its discount per unit', async () => {
    const d = await fx.discount({ type: 'percentage', value: 10 })
    const { o, lineA } = await twoLines({ discountCode: d.code })
    assert.deepEqual([o.discountCents, o.totalCents], [400, 3600])
    const edited = await orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: lineA.id, quantity: 1 }] }, db)
    // A: 1000 − 100; B: 1000 − 100
    assert.deepEqual([edited.subtotalCents, edited.discountCents, edited.totalCents], [2000, 200, 1800])
  })

  test('a paid order whose total rises becomes partially paid; back down it is paid again', async () => {
    const { o, lineA } = await twoLines()
    await orderService.markAsPaid(SHOP, o.id, db)
    const up = await orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: lineA.id, quantity: 4 }] }, db)
    assert.deepEqual([up.totalCents, up.financialStatus], [5000, 'partially_paid'])
    const [event] = (await timeline(o.id)).filter((e) => e.kind === 'edited')
    assert.equal((event!.data as { balanceCents: number }).balanceCents, 1000)
    const down = await orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: lineA.id, quantity: 3 }] }, db)
    assert.deepEqual([down.totalCents, down.financialStatus], [4000, 'paid'])
  })

  test('removing shipping and removing a line (quantity 0); restock false keeps the stock taken', async () => {
    const { o, a, lineA } = await twoLines({
      shipping: { title: 'Standard', code: null, priceCents: 500, freeAboveCents: null },
    })
    const edited = await orderOps.edit(
      SHOP,
      o.id,
      { quantities: [{ orderItemId: lineA.id, quantity: 0 }], shipping: null, restock: false },
      db,
    )
    assert.deepEqual([edited.subtotalCents, edited.shippingCents, edited.totalCents], [1000, 0, 1000])
    assert.equal(await stockOf(a), 7)
    assert.equal((await linesOf(o.id)).size, 1)
  })

  test('refuses: below what shipped, more than is in stock, removing every line, a cancelled order; nothing changes', async () => {
    const { o, lineA, lineB } = await twoLines()
    await orderService.fulfill(SHOP, o.id, db, { lines: [{ orderItemId: lineA.id, quantity: 2 }] })
    await assert.rejects(
      orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: lineA.id, quantity: 1 }] }, db),
      refused('INVALID_STATUS_TRANSITION', /can't go below 2/),
    )
    const scarce = await stocked(100, 1)
    await assert.rejects(
      orderOps.edit(SHOP, o.id, { add: [{ variantId: scarce, quantity: 2 }] }, db),
      refused('OUT_OF_STOCK'),
    )
    assert.equal(await stockOf(scarce), 1)
    const other = await twoLines()
    await assert.rejects(
      orderOps.edit(
        SHOP,
        other.o.id,
        {
          quantities: [
            { orderItemId: other.lineA.id, quantity: 0 },
            { orderItemId: other.lineB.id, quantity: 0 },
          ],
        },
        db,
      ),
      refused('EMPTY_ORDER'),
    )
    assert.equal((await linesOf(other.o.id)).size, 2)
    assert.equal(await stockOf(other.a), 7)
    await orderService.cancel(SHOP, other.o.id, { reason: 'other', restock: false }, db)
    await assert.rejects(
      orderOps.edit(SHOP, other.o.id, { quantities: [{ orderItemId: other.lineB.id, quantity: 1 }] }, db),
      refused('ORDER_CANCELLED'),
    )
    void lineB
  })

  test('no change is no edit: nothing logged', async () => {
    const { o, lineA } = await twoLines()
    await orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: lineA.id, quantity: 3 }] }, db)
    assert.deepEqual(
      (await timeline(o.id)).filter((e) => e.kind === 'edited'),
      [],
    )
  })
})

describe('tags, notes and risk, and the list filters', () => {
  test('tags are normalised and logged; notes go on the timeline; risk and COD are set', async () => {
    const o = await fx.place()
    const tagged = await orderOps.setTags(SHOP, o.id, [' VIP ', 'vip', 'gift  wrap'], db, 'staff@example.test')
    assert.deepEqual(tagged.tags, ['VIP', 'gift wrap'])
    await orderOps.setTags(SHOP, o.id, ['VIP', 'fragile'], db)
    const tags = (await timeline(o.id)).filter((e) => e.kind === 'tags')
    assert.deepEqual(
      tags.map((e) => e.data),
      [
        { added: ['VIP', 'gift wrap'], removed: [] },
        { added: ['fragile'], removed: ['gift wrap'] },
      ],
    )
    assert.equal(tags[0]!.author, 'staff@example.test')
    const noted = await orderOps.addNote(SHOP, o.id, '  Called the buyer  ', db, 'staff')
    assert.ok(noted.events.some((e) => e.kind === 'note' && e.message === 'Called the buyer' && e.author === 'staff'))
    await assert.rejects(orderOps.addNote(SHOP, o.id, '   ', db), refused('INVALID_STATUS_TRANSITION'))
    const risky = await orderOps.setRisk(
      SHOP,
      o.id,
      { riskLevel: 'high', riskReasons: [' new phone ', ''], cod: true },
      db,
    )
    assert.deepEqual([risky.riskLevel, risky.riskReasons, risky.cod], ['high', ['new phone'], true])
    const cleared = await orderOps.setRisk(SHOP, o.id, { riskLevel: null }, db)
    assert.deepEqual([cleared.riskLevel, cleared.cod], [null, true], 'cod omitted stays')
  })

  test('the list filters by tag, risk level and COD', async () => {
    const vip = await fx.place({ tags: ['VIP'] })
    const high = await fx.place({ cod: true })
    await orderOps.setRisk(SHOP, high.id, { riskLevel: 'high' }, db)
    const plain = await fx.place()
    await orderOps.setRisk(SHOP, plain.id, { riskLevel: 'low' }, db)
    const page = { limit: 50, offset: 0 }
    const ids = async (opts: Partial<Parameters<typeof orderService.list>[1]>) =>
      (await orderService.list(SHOP, { ...page, ...opts }, db)).items.map((o) => o.id).sort()
    assert.deepEqual(await ids({ tag: 'VIP' }), [vip.id])
    assert.deepEqual(await ids({ tag: 'nope' }), [])
    assert.deepEqual(await ids({ riskLevel: 'high' }), [high.id])
    assert.deepEqual(await ids({ riskLevel: 'low' }), [plain.id])
    assert.deepEqual(await ids({ cod: true }), [high.id])
    assert.deepEqual(await ids({ cod: false }), [vip.id, plain.id].sort())
    assert.equal((await orderService.list(SHOP, { ...page, cod: false }, db)).total, 2)
    assert.deepEqual(await ids({ cod: true, riskLevel: 'low' }), [])
  })
})

describe('the low-stock alert', () => {
  test('fires once when an order takes stock from above the threshold (default 5) to at or below it', async () => {
    const v = await stocked(100, 7)
    const sent = await fx.hook(['inventory.low_stock'])
    await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 1 }] }, db)
    assert.equal(alerts.length, 0, '6 is still above 5')
    await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 2 }] }, db)
    assert.deepEqual(
      alerts.map((x) => [x.variantId, x.inventoryQuantity, x.threshold]),
      [[v, 4, 5]],
    )
    await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 1 }] }, db)
    assert.equal(alerts.length, 1, 'staying below does not fire again')
    assert.deepEqual(
      (await sent()).map((d) => [d.topic, d.data.variantId, d.data.inventoryQuantity]),
      [['inventory.low_stock', v, 4]],
    )
  })

  test('landing exactly on the threshold fires; untracked variants never do', async () => {
    const v = await stocked(100, 6)
    const free = await stocked(100, null)
    await orderService.create(
      SHOP,
      {
        email: 'a@example.test',
        items: [
          { variantId: v, quantity: 1 },
          { variantId: free, quantity: 50 },
        ],
      },
      db,
    )
    assert.deepEqual(
      alerts.map((x) => [x.variantId, x.inventoryQuantity]),
      [[v, 5]],
    )
  })

  test('the shop’s lowStockThreshold metadata is used', async () => {
    await db
      .update(shops)
      .set({ metadata: JSON.stringify({ lowStockThreshold: 2 }) })
      .where(eq(shops.id, SHOP))
    const v = await stocked(100, 4)
    await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 1 }] }, db)
    assert.equal(alerts.length, 0, '3 is above 2')
    await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 1 }] }, db)
    assert.deepEqual(
      alerts.map((x) => [x.inventoryQuantity, x.threshold]),
      [[2, 2]],
    )
  })

  test('an order edit that takes stock across the threshold fires it too', async () => {
    const v = await stocked(100, 7)
    const o = await orderService.create(SHOP, { email: 'a@example.test', items: [{ variantId: v, quantity: 1 }] }, db)
    await orderOps.edit(SHOP, o.id, { quantities: [{ orderItemId: o.items[0]!.id, quantity: 3 }] }, db)
    assert.deepEqual(
      alerts.map((x) => x.inventoryQuantity),
      [4],
    )
  })
})

describe('shipping many orders', () => {
  test('ships each it can, and reports the ones it can’t with why', async () => {
    const one = await fx.place()
    const two = await fx.place()
    const shipped = await fx.place()
    await orderService.fulfill(SHOP, shipped.id, db)
    const cancelled = await fx.place()
    await orderService.cancel(SHOP, cancelled.id, { reason: 'other', restock: false }, db)
    const MISSING = '00000000-0000-4000-8000-000000000000'
    const result = await orderOps.fulfillMany(SHOP, [one.id, shipped.id, two.id, cancelled.id, MISSING], db, {
      trackingCompany: 'Pathao',
    })
    assert.deepEqual(result.fulfilled, [one.id, two.id])
    assert.deepEqual(
      result.failed.map((f) => [f.id, f.message]),
      [
        [shipped.id, 'Order is already fulfilled'],
        [cancelled.id, 'Order is cancelled'],
        [MISSING, 'Order not found'],
      ],
    )
    assert.equal((await row(one.id)).fulfillmentStatus, 'fulfilled')
    assert.equal((await shipmentsOf(two.id))[0]!.trackingCompany, 'Pathao')
  })

  test('getMany reads this shop’s orders in the order asked', async () => {
    const one = await fx.place()
    const two = await fx.place()
    const got = await orderOps.getMany(SHOP, [two.id, '00000000-0000-4000-8000-000000000000', one.id], db)
    assert.deepEqual(
      got.map((o) => o.id),
      [two.id, one.id],
    )
    assert.ok(got[0]!.items.length === 1)
    assert.deepEqual(await orderOps.getMany('another-shop', [one.id], db), [])
  })
})
