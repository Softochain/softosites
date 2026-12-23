// Counter sales (SoftoChain POS): a sale is an order on the Point of Sale channel, priced from the catalog, paid by split tenders,
// fulfilled at once, idempotent by its key, and stock-safe when an offline till syncs.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { orders, orderTransactions } from '../src/orders.schema'
import { productVariants } from '@shopnex/catalog/schema'
import { channels } from '@shopnex/channels/schema'

const { db, eq, SHOP } = fx
const { OrderError, posService } = await import('../src')

const refused = (code: string) => (e: unknown) => e instanceof OrderError && e.code === code
const stockOf = async (variantId: string) =>
  (await db.select().from(productVariants).where(eq(productVariants.id, variantId)))[0]!.inventoryQuantity
const posOrders = async () => (await db.select().from(orders).where(eq(orders.shopId, SHOP))).length
let n = 0
const key = () => `sale-${Date.now().toString(36)}-${(++n).toString(36)}`

before(async () => {
  await fx.prepareDatabase()
})
beforeEach(fx.cleanup)
after(fx.cleanup)

describe('ringing up a sale', () => {
  test('prices from the catalog, line and order discounts, VAT, split tenders with change, fulfilled at once', async () => {
    const a = await fx.product({ variants: [{ priceCents: 10_000, inventoryQuantity: 10 }] })
    const b = await fx.product({ variants: [{ priceCents: 3_000, inventoryQuantity: 10 }] })
    const res = await posService.createPosSale(
      SHOP,
      {
        key: key(),
        items: [
          { variantId: a.variants[0]!.id, quantity: 2, discountCents: 1_000 },
          { variantId: b.variants[0]!.id, quantity: 3 },
        ],
        orderDiscountCents: 2_800,
        tax: { ratePercent: 15, included: true },
        tenders: [
          { method: 'bkash', amountCents: 20_000, reference: 'TRX9' },
          { method: 'cash', amountCents: 10_000 },
        ],
        register: 'Front Desk',
      },
      db,
    )
    const o = res.order
    assert.equal(res.replayed, false)
    assert.equal(o.subtotalCents, 29_000)
    assert.equal(o.discountCents, 3_800)
    assert.equal(o.totalCents, 25_200)
    assert.equal(o.taxCents, Math.round((25_200 * 15) / 115))
    assert.equal(res.changeCents, 4_800)
    assert.equal(o.financialStatus, 'paid')
    assert.equal(o.fulfillmentStatus, 'fulfilled')
    assert.ok(o.items.every((i) => i.fulfilledQuantity === i.quantity))
    assert.ok(o.tags.includes('pos') && o.tags.includes('register-front-desk'))
    assert.equal(o.paymentGateway, 'manual')
    assert.equal(o.paymentMethodName, 'POS: bKash + Cash')
    const [channel] = await db.select().from(channels).where(eq(channels.id, o.channelId!))
    assert.equal(channel!.handle, 'pos')
    const txs = await db.select().from(orderTransactions).where(eq(orderTransactions.orderId, o.id))
    assert.deepEqual(
      txs.map((t) => [t.gateway, t.amountCents, t.externalId]).sort(),
      [
        ['pos_bkash', 20_000, 'TRX9'],
        ['pos_cash', 5_200, null],
      ],
    )
    // Stock went down through the orders module
    assert.equal(await stockOf(a.variants[0]!.id), 8)
    assert.equal(await stockOf(b.variants[0]!.id), 7)
  })

  test('a walk-in sale has no customer details and cannot leave anything due', async () => {
    const p = await fx.product({ variants: [{ priceCents: 5_000, inventoryQuantity: 5 }] })
    const res = await posService.createPosSale(
      SHOP,
      { key: key(), items: [{ variantId: p.variants[0]!.id, quantity: 1 }], tenders: [{ method: 'cash', amountCents: 5_000 }] },
      db,
    )
    assert.equal(res.order.email, posService.WALK_IN_EMAIL)
    assert.equal(res.order.phone, null)
    await assert.rejects(
      posService.createPosSale(
        SHOP,
        { key: key(), items: [{ variantId: p.variants[0]!.id, quantity: 1 }], tenders: [{ method: 'cash', amountCents: 1_000 }] },
        db,
      ),
      refused('INVALID_PAYMENT'),
    )
    // The refused sale took no stock
    assert.equal(await stockOf(p.variants[0]!.id), 4)
  })

  test('credit (due) for a customer found by phone; the lookup finds them again', async () => {
    const p = await fx.product({ variants: [{ priceCents: 8_000, inventoryQuantity: 5 }] })
    const res = await posService.createPosSale(
      SHOP,
      {
        key: key(),
        phone: '+880 1712-345678',
        name: 'Rahim',
        items: [{ variantId: p.variants[0]!.id, quantity: 1 }],
        tenders: [
          { method: 'cash', amountCents: 3_000 },
          { method: 'due', amountCents: 5_000 },
        ],
      },
      db,
    )
    assert.equal(res.dueCents, 5_000)
    assert.equal(res.order.financialStatus, 'partially_paid')
    assert.equal(res.order.phone, '01712345678')
    const found = await posService.findPosCustomers(SHOP, '01712345678', db)
    assert.equal(found.length, 1)
    assert.equal(found[0]!.id, res.order.customerId)
    assert.deepEqual(await posService.findPosCustomers(SHOP, 'walk', db), [])
  })

  test('online sales are refused when stock is short, and nothing is left behind', async () => {
    const p = await fx.product({ variants: [{ priceCents: 1_000, inventoryQuantity: 1 }] })
    await assert.rejects(
      posService.createPosSale(
        SHOP,
        { key: key(), items: [{ variantId: p.variants[0]!.id, quantity: 2 }], tenders: [{ method: 'cash', amountCents: 2_000 }] },
        db,
      ),
      refused('OUT_OF_STOCK'),
    )
    assert.equal(await stockOf(p.variants[0]!.id), 1)
    assert.equal(await posOrders(), 0)
  })

  test('bad input is refused before anything happens', async () => {
    const p = await fx.product({ variants: [{ priceCents: 1_000, inventoryQuantity: 1 }] })
    const item = { variantId: p.variants[0]!.id, quantity: 1 }
    await assert.rejects(posService.createPosSale(SHOP, { key: 'short', items: [item], tenders: [] }, db), refused('INVALID_PAYMENT'))
    await assert.rejects(posService.createPosSale(SHOP, { key: key(), items: [], tenders: [] }, db), refused('EMPTY_ORDER'))
    await assert.rejects(
      posService.createPosSale(
        SHOP,
        { key: key(), items: [{ variantId: '00000000-0000-4000-8000-000000000000', quantity: 1 }], tenders: [] },
        db,
      ),
      refused('VARIANT_NOT_FOUND'),
    )
  })
})

describe('offline replay', () => {
  test('the same key never makes a second order or takes stock twice', async () => {
    const p = await fx.product({ variants: [{ priceCents: 2_000, inventoryQuantity: 5 }] })
    const sale = {
      key: key(),
      items: [{ variantId: p.variants[0]!.id, quantity: 2 }],
      tenders: [{ method: 'cash' as const, amountCents: 5_000 }],
      offline: true,
    }
    const first = await posService.createPosSale(SHOP, sale, db)
    const again = await posService.createPosSale(SHOP, sale, db)
    const parallel = await Promise.all([
      posService.createPosSale(SHOP, sale, db),
      posService.createPosSale(SHOP, sale, db),
    ])
    assert.equal(first.replayed, false)
    assert.equal(again.replayed, true)
    assert.equal(again.order.id, first.order.id)
    assert.ok(parallel.every((r) => r.replayed && r.order.id === first.order.id))
    assert.equal(await posOrders(), 1)
    assert.equal(await stockOf(p.variants[0]!.id), 3)
  })

  test('an offline sale of stock that ran out meanwhile still syncs: stock goes below zero and the order is flagged', async () => {
    const p = await fx.product({ variants: [{ priceCents: 2_000, inventoryQuantity: 1 }] })
    const res = await posService.createPosSale(
      SHOP,
      {
        key: key(),
        items: [{ variantId: p.variants[0]!.id, quantity: 3 }],
        tenders: [{ method: 'cash', amountCents: 6_000 }],
        offline: true,
        soldAt: '2026-01-02T10:00:00.000Z',
      },
      db,
    )
    assert.deepEqual(res.stockConflicts, [{ variantId: p.variants[0]!.id, quantity: 3 }])
    assert.ok(res.order.tags.includes(posService.POS_CONFLICT_TAG))
    assert.equal(await stockOf(p.variants[0]!.id), -2)
    // Filed under the day it was sold
    assert.equal(new Date(res.order.createdAt).toISOString(), '2026-01-02T10:00:00.000Z')
  })
})

describe('returns and the daily report', () => {
  test('a return at the counter refunds the line and puts it back in stock; the day shows sales, refunds and tenders', async () => {
    const p = await fx.product({ variants: [{ priceCents: 4_000, inventoryQuantity: 5 }] })
    const res = await posService.createPosSale(
      SHOP,
      {
        key: key(),
        items: [{ variantId: p.variants[0]!.id, quantity: 2 }],
        tenders: [
          { method: 'card', amountCents: 3_000 },
          { method: 'cash', amountCents: 5_000 },
        ],
      },
      db,
    )
    assert.equal(await stockOf(p.variants[0]!.id), 3)
    const item = res.order.items[0]!
    const refunded = await posService.refundPosSale(SHOP, res.order.id, { lines: [{ orderItemId: item.id, quantity: 1, restock: true }] }, db)
    assert.equal(refunded.financialStatus, 'partially_refunded')
    assert.equal(await stockOf(p.variants[0]!.id), 4)

    const from = new Date(Date.now() - 86_400_000)
    const to = new Date(Date.now() + 86_400_000)
    const days = await posService.posDailySales(SHOP, { from, to }, db)
    assert.equal(days.length, 1)
    assert.equal(days[0]!.orders, 1)
    assert.equal(days[0]!.totalCents, 8_000)
    assert.equal(days[0]!.refundedCents, 4_000)
    assert.deepEqual(days[0]!.byMethod, { card: 3_000, cash: 5_000 })
  })

  test('only POS sales can be returned at the counter', async () => {
    const online = await fx.place()
    await assert.rejects(
      posService.refundPosSale(SHOP, online.id, { lines: [{ orderItemId: online.items[0]!.id, quantity: 1, restock: true }] }, db),
      refused('ORDER_NOT_FOUND'),
    )
  })
})

describe('the till search', () => {
  test('an exact barcode or SKU comes first; drafts are not sold', async () => {
    const shirt = await fx.product({ title: 'Cotton shirt', variants: [{ priceCents: 1_000, sku: 'SH-1', barcode: '8901234567890' }] })
    await fx.product({ title: 'Barcode poster 8901234567890', variants: [{ priceCents: 500 }] })
    await fx.product({ title: 'Cotton draft', status: 'draft', variants: [{ priceCents: 500 }] } as never)
    const byBarcode = await posService.searchPosVariants(SHOP, '8901234567890', db)
    assert.equal(byBarcode[0]!.variantId, shirt.variants[0]!.id)
    const bySku = await posService.searchPosVariants(SHOP, 'SH-1', db)
    assert.equal(bySku[0]!.variantId, shirt.variants[0]!.id)
    const byTitle = await posService.searchPosVariants(SHOP, 'cotton', db)
    assert.deepEqual(byTitle.map((v) => v.title), ['Cotton shirt'])
  })
})

