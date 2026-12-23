// SoftoChain customer returns (WS-3): requested → approved → received → refunded | exchanged, or rejected. Only shipped units can be
// returned, receiving puts them back into stock, and resolving gives the money back or makes a replacement order.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { orderEvents, orderItems, orderRefunds, orderReturns, orders, orderTransactions } from '../src/orders.schema'
import { productVariants } from '@shopnex/catalog/schema'

const { db, eq, orderService, SHOP } = fx
const { OrderError, orderOps, orderEvent } = await import('../src')

const refused = (code: string, message?: RegExp) => (e: unknown) =>
  e instanceof OrderError && e.code === code && (!message || message.test(e.message))
const MISSING = '00000000-0000-4000-8000-000000000000'
const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!
const lineOf = async (id: string) => (await db.select().from(orderItems).where(eq(orderItems.id, id)))[0]!
const returnOf = async (id: string) => (await db.select().from(orderReturns).where(eq(orderReturns.id, id)))[0]!
const stockOf = async (variantId: string) =>
  (await db.select().from(productVariants).where(eq(productVariants.id, variantId)))[0]!.inventoryQuantity
const stocked = async (priceCents: number, inventoryQuantity = 10) =>
  (await fx.product({ variants: [{ priceCents, inventoryQuantity }] })).variants[0]!.id

/** A paid order for 3 × 1000 of a tracked product, all of it shipped unless `ship` says how many */
async function shippedOrder(ship?: number, paid = true) {
  const v = await stocked(1000)
  const o = await orderService.create(
    SHOP,
    { email: `buyer-${fx.unique()}@example.test`, items: [{ variantId: v, quantity: 3 }] },
    db,
  )
  const line = o.items[0]!
  if (paid) await orderService.markAsPaid(SHOP, o.id, db)
  await orderService.fulfill(SHOP, o.id, db, ship ? { lines: [{ orderItemId: line.id, quantity: ship }] } : {})
  return { o, v, line }
}

const seen: string[] = []
orderEvent.on('test.returns', (_conn, { event }) => void seen.push(event))

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(async () => {
  await fx.cleanup()
  seen.length = 0
})
after(fx.cleanup)

describe('requesting a return', () => {
  test('only shipped units can be returned; more than that is refused, saying how many', async () => {
    const { o, line } = await shippedOrder(2)
    await assert.rejects(
      orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 3 }] }, db),
      (e: unknown) =>
        e instanceof OrderError &&
        e.code === 'INVALID_STATUS_TRANSITION' &&
        e.data?.returnable === 2 &&
        /Only 2 of/.test(e.message),
    )
    const ret = await orderOps.requestReturn(
      SHOP,
      o.id,
      { lines: [{ orderItemId: line.id, quantity: 2 }], reason: ' wrong size ', note: ' ' },
      db,
    )
    assert.deepEqual(
      [ret.status, ret.lines, ret.reason, ret.note],
      ['requested', [{ orderItemId: line.id, quantity: 2 }], 'wrong size', null],
    )
    // Units in an open return can't be asked for again
    await assert.rejects(
      orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db),
      refused('INVALID_STATUS_TRANSITION', /Only 0 of/),
    )
    const events = await db.select().from(orderEvents).where(eq(orderEvents.orderId, o.id))
    assert.ok(events.some((e) => e.kind === 'return' && /Return requested for 2 item\(s\): wrong size/.test(e.message)))
  })

  test('an unshipped order, no lines, a cancelled order and an unknown one are refused', async () => {
    const unshipped = await fx.place()
    await assert.rejects(
      orderOps.requestReturn(SHOP, unshipped.id, { lines: [{ orderItemId: unshipped.items[0]!.id, quantity: 1 }] }, db),
      refused('INVALID_STATUS_TRANSITION', /must have shipped/),
    )
    await assert.rejects(
      orderOps.requestReturn(SHOP, unshipped.id, { lines: [] }, db),
      refused('INVALID_STATUS_TRANSITION'),
    )
    const c = await fx.place()
    await orderService.cancel(SHOP, c.id, { reason: 'other', restock: false }, db)
    await assert.rejects(
      orderOps.requestReturn(SHOP, c.id, { lines: [{ orderItemId: c.items[0]!.id, quantity: 1 }] }, db),
      refused('ORDER_CANCELLED'),
    )
    await assert.rejects(
      orderOps.requestReturn(SHOP, MISSING, { lines: [{ orderItemId: MISSING, quantity: 1 }] }, db),
      refused('ORDER_NOT_FOUND'),
    )
  })
})

describe('the return’s steps', () => {
  test('request → approve → receive (restocks, order.returned) → resolve with a refund of the items’ value', async () => {
    const { o, v, line } = await shippedOrder()
    assert.equal(await stockOf(v), 7)
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 2 }] }, db)
    assert.equal((await orderOps.approveReturn(SHOP, o.id, ret.id, db)).status, 'approved')
    seen.length = 0
    const received = await orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db)
    assert.deepEqual([received.status, received.restocked], ['received', true])
    assert.equal(await stockOf(v), 9)
    assert.deepEqual(seen, ['order.returned'])
    seen.length = 0
    const resolved = await orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund' }, db)
    assert.equal(resolved.status, 'refunded')
    assert.equal(await stockOf(v), 9, 'no second restock')
    const [refund] = await db.select().from(orderRefunds).where(eq(orderRefunds.orderId, o.id))
    assert.deepEqual([refund!.amountCents, resolved.refundId], [2000, refund!.id])
    assert.deepEqual(refund!.lines, [{ orderItemId: line.id, quantity: 2, restock: false }])
    assert.deepEqual(seen, ['order.refunded'])
    const order = await row(o.id)
    assert.deepEqual([order.financialStatus, order.fulfillmentStatus], ['partially_refunded', 'fulfilled'])
    assert.equal((await lineOf(line.id)).refundedQuantity, 2)
    // The returned units can't be returned again; the third one can
    await assert.rejects(
      orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 2 }] }, db),
      refused('INVALID_STATUS_TRANSITION', /Only 1 of/),
    )
  })

  test('receiving without restock leaves the stock; a refund amount can be given', async () => {
    const { o, v, line } = await shippedOrder()
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await orderOps.approveReturn(SHOP, o.id, ret.id, db)
    assert.equal((await orderOps.receiveReturn(SHOP, o.id, ret.id, { restock: false }, db)).restocked, false)
    assert.equal(await stockOf(v), 7)
    await orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund', amountCents: 700 }, db)
    assert.deepEqual(
      (await db.select().from(orderRefunds).where(eq(orderRefunds.orderId, o.id))).map((r) => r.amountCents),
      [700],
    )
  })

  test('returning the shipped unit of a partly shipped line leaves the unshipped one to ship', async () => {
    const { o, v, line } = await shippedOrder(1)
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await orderOps.approveReturn(SHOP, o.id, ret.id, db)
    await orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db)
    await orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund' }, db)
    const after = await lineOf(line.id)
    assert.deepEqual(
      [after.fulfilledQuantity, after.refundedQuantity, after.cancelledQuantity],
      [1, 1, 0],
      'the unshipped units are still owed to the buyer',
    )
    assert.equal((await row(o.id)).fulfillmentStatus, 'partially_fulfilled')
    // The same unit can't be returned (and refunded) a second time
    await assert.rejects(
      orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db),
      refused('INVALID_STATUS_TRANSITION', /Only 0 of/),
    )
    // The two units still owed ship
    await orderService.fulfill(SHOP, o.id, db)
    assert.equal((await lineOf(line.id)).fulfilledQuantity, 3)
    assert.equal(await stockOf(v), 8)
  })

  test('rejecting from requested or approved; a rejected return frees its units', async () => {
    const { o, line } = await shippedOrder()
    const one = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 3 }] }, db)
    const rejected = await orderOps.rejectReturn(SHOP, o.id, one.id, db, 'used item')
    assert.deepEqual([rejected.status, rejected.note], ['rejected', 'used item'])
    const two = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 3 }] }, db)
    await orderOps.approveReturn(SHOP, o.id, two.id, db)
    assert.equal((await orderOps.rejectReturn(SHOP, o.id, two.id, db)).status, 'rejected')
    await assert.rejects(orderOps.approveReturn(SHOP, o.id, two.id, db), refused('INVALID_STATUS_TRANSITION'))
    await assert.rejects(orderOps.receiveReturn(SHOP, o.id, two.id, {}, db), refused('INVALID_STATUS_TRANSITION'))
  })

  test('steps out of order are refused and change nothing', async () => {
    const { o, v, line } = await shippedOrder()
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await assert.rejects(
      orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db),
      refused('INVALID_STATUS_TRANSITION', /A requested return can't be received \(approve it first\)/),
    )
    await assert.rejects(
      orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund' }, db),
      refused('INVALID_STATUS_TRANSITION', /receive it first/),
    )
    await orderOps.approveReturn(SHOP, o.id, ret.id, db)
    await assert.rejects(orderOps.approveReturn(SHOP, o.id, ret.id, db), refused('INVALID_STATUS_TRANSITION'))
    await assert.rejects(
      orderOps.resolveReturn(
        SHOP,
        o.id,
        ret.id,
        { resolution: 'exchange', items: [{ variantId: v, quantity: 1 }] },
        db,
      ),
      refused('INVALID_STATUS_TRANSITION', /receive it first/),
    )
    await orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db)
    await assert.rejects(orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db), refused('INVALID_STATUS_TRANSITION'))
    await assert.rejects(orderOps.rejectReturn(SHOP, o.id, ret.id, db), refused('INVALID_STATUS_TRANSITION'))
    await orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund' }, db)
    await assert.rejects(
      orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'refund' }, db),
      refused('INVALID_STATUS_TRANSITION'),
    )
    assert.equal(await stockOf(v), 8, 'restocked once')
    assert.equal((await db.select().from(orderRefunds).where(eq(orderRefunds.orderId, o.id))).length, 1)
  })

  test('an unknown return, or one from another order, is not found', async () => {
    const { o, line } = await shippedOrder()
    const other = await shippedOrder()
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await assert.rejects(orderOps.approveReturn(SHOP, o.id, MISSING, db), refused('RETURN_NOT_FOUND'))
    await assert.rejects(orderOps.approveReturn(SHOP, other.o.id, ret.id, db), refused('RETURN_NOT_FOUND'))
    await assert.rejects(orderOps.approveReturn('another-shop', o.id, ret.id, db), refused('ORDER_NOT_FOUND'))
  })
})

describe('exchanging', () => {
  test('makes a new order tagged exchange, paid by the returned items’ value; the returned units leave the old order', async () => {
    const { o, line } = await shippedOrder()
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await orderOps.approveReturn(SHOP, o.id, ret.id, db)
    await orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db)
    const replacementVariant = await stocked(800, 5)
    const exchanged = await orderOps.resolveReturn(
      SHOP,
      o.id,
      ret.id,
      { resolution: 'exchange', items: [{ variantId: replacementVariant, quantity: 1 }], note: 'size M' },
      db,
    )
    assert.equal(exchanged.status, 'exchanged')
    const replacement = await row(exchanged.exchangeOrderId!)
    assert.ok(replacement.tags.includes('exchange'))
    assert.equal(replacement.customerId, o.customerId)
    assert.equal(replacement.financialStatus, 'paid', 'credit 1000 covers 800')
    assert.match(replacement.note!, new RegExp(`^Exchange for #${o.orderNumber}\\nsize M$`))
    const credit = await db.select().from(orderTransactions).where(eq(orderTransactions.orderId, replacement.id))
    assert.deepEqual(
      credit.map((t) => [t.kind, t.gateway, t.amountCents]),
      [['sale', 'exchange', 800]],
    )
    assert.equal(await stockOf(replacementVariant), 4)
    // The old order: a 0 refund for the returned unit, its money untouched
    const refunds = await db.select().from(orderRefunds).where(eq(orderRefunds.orderId, o.id))
    assert.deepEqual(
      refunds.map((r) => r.amountCents),
      [0],
    )
    assert.equal((await lineOf(line.id)).refundedQuantity, 1)
    assert.equal((await row(o.id)).financialStatus, 'paid')
  })

  test('a dearer replacement is partly paid; no replacement items is refused', async () => {
    const { o, line } = await shippedOrder()
    const ret = await orderOps.requestReturn(SHOP, o.id, { lines: [{ orderItemId: line.id, quantity: 1 }] }, db)
    await orderOps.approveReturn(SHOP, o.id, ret.id, db)
    await orderOps.receiveReturn(SHOP, o.id, ret.id, {}, db)
    await assert.rejects(
      orderOps.resolveReturn(SHOP, o.id, ret.id, { resolution: 'exchange', items: [] }, db),
      refused('EMPTY_ORDER'),
    )
    const dear = await stocked(1500, 5)
    const exchanged = await orderOps.resolveReturn(
      SHOP,
      o.id,
      ret.id,
      { resolution: 'exchange', items: [{ variantId: dear, quantity: 1 }] },
      db,
    )
    const replacement = await row(exchanged.exchangeOrderId!)
    assert.equal(replacement.financialStatus, 'partially_paid')
    // The rest is still due
    await orderService.markAsPaid(SHOP, replacement.id, db)
    const sales = await db.select().from(orderTransactions).where(eq(orderTransactions.orderId, replacement.id))
    assert.deepEqual(
      sales.map((t) => t.amountCents).sort((a, b) => a - b),
      [500, 1000],
    )
  })
})
