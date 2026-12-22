// Analytics → Reports: sales by day (with the timezone's day cut, refunds and what counts as a sale), by product and by
// collection, top customers, low stock, paging, the CSV writer and the routes (scopes, input checks, CSV export).
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { ORPCError, call } from '@orpc/server'
import { hasScope } from '@shopnex/core/scopes'
import type { ApiScope } from '@shopnex/core/schema'
import * as fx from './fixtures'
import { orderItems, orders, orderTransactions } from '../src/orders.schema'
import { collections, productCollections, productVariants } from '@shopnex/catalog/schema'
import { channels } from '@shopnex/channels/schema'

const { db, eq, SHOP, OTHER_SHOP } = fx
const { inArray } = await import('drizzle-orm')
const { orderReports } = await import('../src')
const { configureRpc } = await import('@shopnex/rpc')
const { ordersModule } = await import('../src/orders.module')
const { toCsv, csvMoney } = orderReports

const shop = { id: SHOP, storefrontUrl: null, currency: 'USD' } as never
let who: 'staff' | { token: ApiScope[] } = 'staff'

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
  configureRpc({
    session: () =>
      Promise.resolve(
        who === 'staff'
          ? ({ session: { activeOrganizationId: SHOP }, user: { id: 'u1', email: 's@example.test' } } as never)
          : null,
      ),
    adminShop: () => Promise.resolve({ shop, role: 'admin' as const, superAdmin: false }),
    token: () =>
      Promise.resolve(typeof who === 'object' ? ({ shop, token: { scopes: who.token, appId: null } } as never) : null),
    hasScope,
  })
})
async function cleanup() {
  who = 'staff'
  await db.delete(collections).where(inArray(collections.shopId, [SHOP, OTHER_SHOP]))
  await fx.cleanup()
}
beforeEach(cleanup)
after(cleanup)

type Line = {
  productId?: string | null
  title?: string
  unitPriceCents: number
  quantity: number
  discountCents?: number
}

/** An order placed at this instant (UTC), with these line items */
async function order(
  at: string,
  patch: Partial<typeof orders.$inferInsert> & { shopId?: string } = {},
  lines: Line[] = [],
) {
  const shopId = patch.shopId ?? SHOP
  await fx.onlineStore(shopId)
  const [channel] = await db.select().from(channels).where(eq(channels.shopId, shopId))
  const [o] = await db
    .insert(orders)
    .values({
      shopId,
      orderNumber: Math.floor(Math.random() * 1e8),
      channelId: channel!.id,
      email: 'a@example.test',
      subtotalCents: 1000,
      totalCents: 1000,
      createdAt: new Date(at),
      ...patch,
    })
    .returning()
  if (lines.length)
    await db.insert(orderItems).values(
      lines.map((l) => ({
        orderId: o!.id,
        productId: l.productId ?? null,
        title: l.title ?? 'Item',
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
        discountCents: l.discountCents ?? 0,
      })),
    )
  return o!
}

async function refund(orderId: string, amountCents: number, status: 'success' | 'pending' = 'success') {
  await db
    .insert(orderTransactions)
    .values({ orderId, kind: 'refund', status, gateway: 'manual', amountCents, currency: 'USD' })
}

async function collection(title: string, productIds: string[], shopId = SHOP) {
  const [c] = await db
    .insert(collections)
    .values({ shopId, title, slug: `${title.toLowerCase().replace(/\W+/g, '-')}-${fx.unique()}` })
    .returning()
  if (productIds.length)
    await db.insert(productCollections).values(productIds.map((productId) => ({ productId, collectionId: c!.id })))
  return c!
}

const RANGE = { from: '2025-03-10', to: '2025-03-12', timezone: 'UTC' }
const PAGE = { limit: 50, offset: 0 }

describe('sales by day', () => {
  test('one zero-filled row per day of the range, oldest first', async () => {
    const { days, totals } = await orderReports.salesByDay(SHOP, RANGE, db)
    assert.deepEqual(
      days.map((d) => d.date),
      ['2025-03-10', '2025-03-11', '2025-03-12'],
    )
    assert.ok(days.every((d) => d.orders === 0 && d.totalSalesCents === 0))
    assert.equal(totals.orders, 0)
  })

  test('gross, discounts, shipping, tax, refunds, net and total per day, and their totals', async () => {
    await order('2025-03-10T12:00:00Z', {
      subtotalCents: 1000,
      discountCents: 100,
      shippingCents: 500,
      taxCents: 80,
      totalCents: 1480,
    })
    await order('2025-03-10T18:00:00Z', { subtotalCents: 2000, totalCents: 2000, financialStatus: 'paid' })
    const partly = await order('2025-03-12T09:00:00Z', {
      subtotalCents: 3000,
      totalCents: 3000,
      financialStatus: 'partially_refunded',
    })
    await refund(partly.id, 300)
    await refund(partly.id, 50, 'pending')
    const { days, totals } = await orderReports.salesByDay(SHOP, RANGE, db)
    assert.deepEqual(days[0], {
      date: '2025-03-10',
      orders: 2,
      grossSalesCents: 3000,
      discountsCents: 100,
      refundsCents: 0,
      netSalesCents: 2900,
      shippingCents: 500,
      taxCents: 80,
      totalSalesCents: 3480,
    })
    assert.deepEqual([days[1]?.orders, days[1]?.totalSalesCents], [0, 0])
    assert.deepEqual(
      [days[2]?.orders, days[2]?.refundsCents, days[2]?.netSalesCents, days[2]?.totalSalesCents],
      [1, 300, 2700, 2700],
      'only the refund that went through is subtracted',
    )
    assert.deepEqual(
      [totals.orders, totals.grossSalesCents, totals.refundsCents, totals.netSalesCents, totals.totalSalesCents],
      [3, 6000, 300, 5600, 6180],
    )
  })

  test('cancelled, voided and fully refunded orders, other shops and days outside the range are left out', async () => {
    await order('2025-03-11T12:00:00Z', { totalCents: 100, subtotalCents: 100 })
    await order('2025-03-11T12:00:00Z', { cancelledAt: new Date('2025-03-11T13:00:00Z') })
    await order('2025-03-11T12:00:00Z', { financialStatus: 'voided' })
    const gone = await order('2025-03-11T12:00:00Z', { financialStatus: 'refunded' })
    await refund(gone.id, 1000)
    await order('2025-03-11T12:00:00Z', { shopId: OTHER_SHOP })
    await order('2025-03-09T23:59:00Z')
    await order('2025-03-13T00:00:00Z')
    const { totals } = await orderReports.salesByDay(SHOP, RANGE, db)
    assert.deepEqual([totals.orders, totals.totalSalesCents, totals.refundsCents], [1, 100, 0])
  })

  test('days are cut in the timezone asked for', async () => {
    // 02:00 UTC on the 11th is 22:00 on the 10th in New York (UTC-4 after 9 March 2025)
    await order('2025-03-11T02:00:00Z', { totalCents: 700, subtotalCents: 700 })
    // 23:30 UTC on the 12th is the 13th in Tokyo (UTC+9): outside the range there
    await order('2025-03-12T23:30:00Z', { totalCents: 50, subtotalCents: 50 })
    const utc = await orderReports.salesByDay(SHOP, RANGE, db)
    assert.deepEqual(
      utc.days.map((d) => d.totalSalesCents),
      [0, 700, 50],
    )
    const ny = await orderReports.salesByDay(SHOP, { ...RANGE, timezone: 'America/New_York' }, db)
    assert.deepEqual(
      ny.days.map((d) => d.totalSalesCents),
      [700, 0, 50],
    )
    const tokyo = await orderReports.salesByDay(SHOP, { ...RANGE, timezone: 'Asia/Tokyo' }, db)
    assert.deepEqual(
      tokyo.days.map((d) => d.totalSalesCents),
      [0, 700, 0],
    )
    // A name Postgres doesn't know is read as UTC
    const unknown = await orderReports.salesByDay(SHOP, { ...RANGE, timezone: 'Not/AZone' }, db)
    assert.deepEqual(
      unknown.days.map((d) => d.totalSalesCents),
      [0, 700, 50],
    )
  })
})

describe('sales by product and collection', () => {
  test('quantity, sales after line discounts and orders per product, best first; deleted products by their old title', async () => {
    const shirt = await fx.product({ title: 'Shirt' })
    const hat = await fx.product({ title: 'Hat' })
    await order('2025-03-10T12:00:00Z', {}, [
      { productId: shirt.id, title: 'Shirt (old)', unitPriceCents: 1000, quantity: 2, discountCents: 200 },
      { productId: hat.id, unitPriceCents: 500, quantity: 1 },
    ])
    await order('2025-03-11T12:00:00Z', {}, [{ productId: shirt.id, unitPriceCents: 1000, quantity: 1 }])
    await order('2025-03-11T12:00:00Z', {}, [{ productId: null, title: 'Gone', unitPriceCents: 400, quantity: 3 }])
    // Not counted
    await order('2025-03-11T12:00:00Z', { cancelledAt: new Date() }, [
      { productId: hat.id, unitPriceCents: 500, quantity: 9 },
    ])
    await order('2025-03-20T12:00:00Z', {}, [{ productId: hat.id, unitPriceCents: 500, quantity: 9 }])

    const { items, total } = await orderReports.salesByProduct(SHOP, RANGE, PAGE, db)
    assert.equal(total, 3)
    assert.deepEqual(
      items.map((i) => [i.title, i.quantity, i.salesCents, i.orders, i.productId]),
      [
        ['Shirt', 3, 2800, 2, shirt.id],
        ['Gone', 3, 1200, 1, null],
        ['Hat', 1, 500, 1, hat.id],
      ],
    )
    const second = await orderReports.salesByProduct(SHOP, RANGE, { limit: 1, offset: 1 }, db)
    assert.deepEqual([second.total, second.items.map((i) => i.title)], [3, ['Gone']])
  })

  test('per collection, a product in two collections counts in both; products in none are not listed', async () => {
    const shirt = await fx.product({ title: 'Shirt' })
    const hat = await fx.product({ title: 'Hat' })
    const loose = await fx.product({ title: 'Loose' })
    await collection('Summer', [shirt.id, hat.id])
    await collection('Tops', [shirt.id])
    await collection('Empty', [])
    await order('2025-03-10T12:00:00Z', {}, [
      { productId: shirt.id, unitPriceCents: 1000, quantity: 2 },
      { productId: hat.id, unitPriceCents: 500, quantity: 1 },
      { productId: loose.id, unitPriceCents: 9999, quantity: 1 },
    ])
    await order('2025-03-11T12:00:00Z', { financialStatus: 'voided' }, [
      { productId: shirt.id, unitPriceCents: 1000, quantity: 5 },
    ])
    const { items, total } = await orderReports.salesByCollection(SHOP, RANGE, PAGE, db)
    assert.equal(total, 2)
    assert.deepEqual(
      items.map((i) => [i.title, i.quantity, i.salesCents, i.orders]),
      [
        ['Summer', 3, 2500, 1],
        ['Tops', 2, 2000, 1],
      ],
    )
  })
})

describe('top customers', () => {
  test('orders, spend and last order in the period, biggest spender first; guests and other shops left out', async () => {
    const ada = await fx.customer({ name: 'Ada' })
    const bob = await fx.customer({ name: 'Bob' })
    await order('2025-03-10T12:00:00Z', { customerId: ada.id, totalCents: 1000 })
    await order('2025-03-12T08:15:00Z', { customerId: ada.id, totalCents: 1500 })
    await order('2025-03-11T12:00:00Z', { customerId: bob.id, totalCents: 4000 })
    await order('2025-03-11T12:00:00Z', { customerId: bob.id, totalCents: 9000, cancelledAt: new Date() })
    await order('2025-03-11T12:00:00Z', { customerId: null, totalCents: 99_999 })
    await order('2025-04-01T12:00:00Z', { customerId: ada.id, totalCents: 99_999 })
    const { items, total } = await orderReports.topCustomers(SHOP, RANGE, PAGE, db)
    assert.equal(total, 2)
    assert.deepEqual(
      items.map((c) => [c.name, c.email, c.orders, c.spentCents, c.lastOrderAt]),
      [
        ['Bob', bob.email, 1, 4000, '2025-03-11 12:00'],
        ['Ada', ada.email, 2, 2500, '2025-03-12 08:15'],
      ],
    )
    const ny = await orderReports.topCustomers(SHOP, { ...RANGE, timezone: 'America/New_York' }, PAGE, db)
    assert.equal(ny.items.find((c) => c.name === 'Ada')?.lastOrderAt, '2025-03-12 04:15')
  })
})

describe('low stock', () => {
  test('tracked variants at or below the threshold, lowest first; untracked, archived and other shops left out', async () => {
    const tee = await fx.product({
      title: 'Tee',
      options: [{ name: 'Size', values: ['S', 'M', 'L'] }],
      variants: [
        { options: { Size: 'S' }, priceCents: 1000 },
        { options: { Size: 'M' }, priceCents: 1000 },
        { options: { Size: 'L' }, priceCents: 1000 },
      ],
    })
    const mug = await fx.product({ title: 'Mug' })
    const old = await fx.product({ title: 'Old', status: 'archived' })
    const elsewhere = await fx.product({ title: 'Elsewhere' }, OTHER_SHOP)
    const set = (id: string, inventoryQuantity: number | null) =>
      db.update(productVariants).set({ inventoryQuantity }).where(eq(productVariants.id, id))
    const [s, m, l] = tee.variants
    await set(s!.id, 0)
    await set(m!.id, 5)
    await set(l!.id, 6)
    await set(mug.variants[0]!.id, 2)
    await set(old.variants[0]!.id, 1)
    await set(elsewhere.variants[0]!.id, 1)
    const { items, total } = await orderReports.lowStock(SHOP, { threshold: 5 }, PAGE, db)
    assert.equal(total, 3)
    assert.deepEqual(
      items.map((i) => [i.productTitle, i.variantTitle, i.quantity]),
      [
        ['Tee', s!.title, 0],
        ['Mug', null, 2],
        ['Tee', m!.title, 5],
      ],
    )
    assert.equal((await orderReports.lowStock(SHOP, { threshold: 0 }, PAGE, db)).total, 1)
    // The product untracked (null) is never low
    await set(mug.variants[0]!.id, null)
    assert.equal((await orderReports.lowStock(SHOP, { threshold: 100 }, PAGE, db)).total, 3)
  })
})

describe('CSV', () => {
  const cols = [
    { header: 'Name', value: (r: { name: unknown; n?: number }) => r.name },
    { header: 'N', value: (r: { name: unknown; n?: number }) => r.n },
  ]

  test('quotes commas, quotes and newlines; CRLF between lines; empty for null', () => {
    assert.equal(
      toCsv(
        [
          { name: 'plain', n: 1 },
          { name: 'a,b', n: 2 },
          { name: 'say "hi"' },
          { name: 'two\nlines', n: 0 },
          { name: null, n: 3 },
        ],
        cols,
      ),
      'Name,N\r\nplain,1\r\n"a,b",2\r\n"say ""hi""",\r\n"two\nlines",0\r\n,3',
    )
  })

  test("text starting with = + - @ (or a tab) gets a leading ' so spreadsheets do not run it; numbers stay numbers", () => {
    assert.equal(
      toCsv(
        [
          { name: '=HYPERLINK("http://x")', n: -5 },
          { name: '+1', n: 1 },
          { name: '-2', n: 1 },
          { name: '@SUM(A1)', n: 1 },
          { name: '\tx', n: 1 },
          { name: 'a=b', n: 1 },
        ],
        cols,
      ),
      [`Name,N`, `"'=HYPERLINK(""http://x"")",-5`, `'+1,1`, `'-2,1`, `'@SUM(A1),1`, `'\tx,1`, `a=b,1`].join('\r\n'),
    )
  })

  test('money as plain decimals in the currency', () => {
    assert.deepEqual(
      [csvMoney(123456, 2), csvMoney(5, 2), csvMoney(500, 0), csvMoney(1234, 3)],
      ['1234.56', '0.05', '500', '1.234'],
    )
  })
})

describe('routes', () => {
  const { analytics } = ordersModule.router
  const run = <T>(procedure: unknown, input?: unknown) =>
    call(procedure as Parameters<typeof call>[0], input, {
      context: { headers: new Headers(typeof who === 'object' ? { authorization: 'Bearer sk_test' } : {}) },
    } as never) as Promise<T>
  const refused = (code: string) => (e: unknown) => e instanceof ORPCError && e.code === code

  test('sales by day and its CSV, with money in the shop currency', async () => {
    await order('2025-03-10T12:00:00Z', { subtotalCents: 1234, totalCents: 1234 })
    const report = await run<{ totals: { totalSalesCents: number } }>(analytics.salesByDay, RANGE)
    assert.equal(report.totals.totalSalesCents, 1234)
    const { filename, csv } = await run<{ filename: string; csv: string }>(analytics.reportCsv, {
      report: 'salesByDay',
      ...RANGE,
    })
    assert.equal(filename, 'sales-by-day_2025-03-10_2025-03-12.csv')
    const lines = csv.split('\r\n')
    assert.equal(lines.length, 4)
    assert.match(lines[0]!, /^Date,Orders,Gross sales \(USD\),/)
    assert.equal(lines[1], '2025-03-10,1,12.34,0.00,0.00,12.34,0.00,0.00,12.34')
  })

  test('customer names that look like formulas are guarded in the export', async () => {
    const evil = await fx.customer({ name: '=cmd|calc' })
    await order('2025-03-11T12:00:00Z', { customerId: evil.id })
    const { csv } = await run<{ csv: string }>(analytics.reportCsv, { report: 'topCustomers', ...RANGE })
    assert.match(csv.split('\r\n')[1]!, /^'=cmd\|calc,/)
  })

  test('low stock and its CSV need read_products from a token; the sales reports need read_orders', async () => {
    who = { token: ['read_orders'] }
    await assert.rejects(run(analytics.lowStock, {}), refused('FORBIDDEN'))
    await assert.rejects(run(analytics.lowStockCsv, {}), refused('FORBIDDEN'))
    await run(analytics.salesByProduct, RANGE)
    who = { token: ['read_products'] }
    await assert.rejects(run(analytics.salesByDay, RANGE), refused('FORBIDDEN'))
    const { filename, csv } = await run<{ filename: string; csv: string }>(analytics.lowStockCsv, {})
    assert.match(filename, /^low-stock_\d{4}-\d{2}-\d{2}\.csv$/)
    assert.equal(csv, 'Product,Variant,SKU,Inventory')
  })

  test('a range must be ordered, not too long, in YYYY-MM-DD, and pages are at most 500 rows', async () => {
    const bad = (e: unknown) => e instanceof ORPCError && e.code === 'BAD_REQUEST'
    await assert.rejects(run(analytics.salesByDay, { ...RANGE, from: '2025-03-13' }), bad)
    await assert.rejects(run(analytics.salesByDay, { ...RANGE, from: '2020-01-01' }), bad)
    await assert.rejects(run(analytics.salesByDay, { ...RANGE, from: '10/03/2025' }), bad)
    await assert.rejects(run(analytics.salesByDay, { ...RANGE, timezone: 'Mars/Base' }), bad)
    await assert.rejects(run(analytics.topCustomers, { ...RANGE, limit: 501 }), bad)
    await run(analytics.topCustomers, { ...RANGE, limit: 500 })
  })
})
