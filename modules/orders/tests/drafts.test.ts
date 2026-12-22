// SoftoChain draft orders (WS-3): staff put an order together, send the buyer a secret invoice link, and it becomes a real order when
// the buyer confirms it from the link or staff complete it.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { draftOrders, orders } from '../src/orders.schema'
import { productVariants } from '@shopnex/catalog/schema'

const { db, eq, SHOP } = fx
const { OrderError, draftService } = await import('../src')

const refused = (code: string, message?: RegExp) => (e: unknown) =>
  e instanceof OrderError && e.code === code && (!message || message.test(e.message))
const MISSING = '00000000-0000-4000-8000-000000000000'
const orderRow = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!
const stockOf = async (variantId: string) =>
  (await db.select().from(productVariants).where(eq(productVariants.id, variantId)))[0]!.inventoryQuantity
const stocked = async (priceCents: number, inventoryQuantity = 10) =>
  (await fx.product({ variants: [{ priceCents, inventoryQuantity }] })).variants[0]!.id
const clearDrafts = () => db.delete(draftOrders).where(eq(draftOrders.shopId, SHOP))

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(async () => {
  await clearDrafts()
  await fx.cleanup()
})
after(async () => {
  await clearDrafts()
  await fx.cleanup()
})

describe('making a draft', () => {
  test('keeps the lines and the buyer’s details, cleaned; COD by default; the preview prices it from the catalog', async () => {
    const v = await stocked(1200)
    const draft = await draftService.createDraft(
      SHOP,
      {
        lines: [{ variantId: v, quantity: 2 }],
        email: '  Ada@Example.TEST ',
        name: ' Ada ',
        shipping: { title: 'Inside Dhaka', priceCents: 6000 },
        tags: ['fb', 'FB'],
      },
      db,
    )
    assert.deepEqual(
      [draft.status, draft.email, draft.name, draft.cod, draft.tags, draft.invoiceToken],
      ['open', 'ada@example.test', 'Ada', true, ['fb'], null],
    )
    const shown = await draftService.getDraft(SHOP, draft.id, db)
    assert.deepEqual(
      [shown.subtotalCents, shown.shippingCents, shown.estimatedTotalCents, shown.items[0]?.available],
      [2400, 6000, 8400, 10],
    )
    assert.equal(await stockOf(v), 10, 'a draft takes no stock')
  })

  test('an unknown variant or a quantity below 1 is refused; another shop’s draft is not found', async () => {
    await assert.rejects(
      draftService.createDraft(SHOP, { lines: [{ variantId: MISSING, quantity: 1 }] }, db),
      refused('VARIANT_NOT_FOUND'),
    )
    const v = await stocked(100)
    await assert.rejects(
      draftService.createDraft(SHOP, { lines: [{ variantId: v, quantity: 0 }] }, db),
      refused('INVALID_STATUS_TRANSITION'),
    )
    const draft = await draftService.createDraft(SHOP, { lines: [{ variantId: v, quantity: 1 }] }, db)
    await assert.rejects(draftService.getDraft('another-shop', draft.id, db), refused('DRAFT_NOT_FOUND'))
  })
})

describe('the invoice link', () => {
  test('sendInvoice gives a token and path; sending again keeps it; findByToken shows the draft', async () => {
    const v = await stocked(1000)
    const draft = await draftService.createDraft(
      SHOP,
      { lines: [{ variantId: v, quantity: 1 }], email: 'a@example.test' },
      db,
    )
    const sent = await draftService.sendInvoice(SHOP, draft.id, db)
    assert.match(sent.token, /^[\w-]{20,64}$/)
    assert.equal(sent.path, `/invoice/${sent.token}`)
    assert.equal(sent.draft.status, 'invoice_sent')
    assert.equal((await draftService.sendInvoice(SHOP, draft.id, db)).token, sent.token)
    const found = await draftService.findByToken(sent.token, db)
    assert.deepEqual([found?.id, found?.shopId, found?.subtotalCents], [draft.id, SHOP, 1000])
  })

  test('a wrong or malformed token finds nothing', async () => {
    assert.equal(await draftService.findByToken('a'.repeat(32), db), null)
    assert.equal(await draftService.findByToken('short', db), null)
    assert.equal(await draftService.findByToken("x' or '1'='1 -- padding padding", db), null)
    await assert.rejects(draftService.completeByToken('a'.repeat(32), {}, db), refused('DRAFT_NOT_FOUND'))
  })

  test('a draft with no items can’t be sent', async () => {
    const draft = await draftService.createDraft(SHOP, { lines: [], email: 'a@example.test' }, db)
    await assert.rejects(draftService.sendInvoice(SHOP, draft.id, db), refused('EMPTY_ORDER'))
  })
})

describe('completing a draft', () => {
  test('the buyer confirming the link makes the order: stock taken, tagged draft, COD; confirming twice is refused', async () => {
    const v = await stocked(1000)
    const draft = await draftService.createDraft(
      SHOP,
      {
        lines: [{ variantId: v, quantity: 2 }],
        email: 'a@example.test',
        tags: ['facebook'],
        shipping: { title: 'Courier', priceCents: 500 },
        note: 'call first',
      },
      db,
    )
    const { token } = await draftService.sendInvoice(SHOP, draft.id, db)
    const { draft: done, order } = await draftService.completeByToken(
      token,
      { name: 'Ada Buyer', phone: '+8801700000000', shippingAddress: fx.address },
      db,
    )
    assert.deepEqual([done.status, done.orderId], ['completed', order.id])
    const o = await orderRow(order.id)
    assert.deepEqual(o.tags, ['facebook', 'draft'])
    assert.deepEqual(
      [o.cod, o.paymentMethodName, o.financialStatus, o.email, o.phone, o.note],
      [true, 'Cash on delivery', 'pending', 'a@example.test', '+8801700000000', 'call first'],
    )
    assert.deepEqual([o.subtotalCents, o.shippingCents, o.totalCents], [2000, 500, 2500])
    assert.equal(await stockOf(v), 8)
    await assert.rejects(
      draftService.completeByToken(token, {}, db),
      refused('INVALID_STATUS_TRANSITION', /already confirmed/),
    )
    await assert.rejects(draftService.completeDraft(SHOP, draft.id, {}, db), refused('INVALID_STATUS_TRANSITION'))
    await assert.rejects(
      draftService.updateDraft(SHOP, draft.id, { note: 'x' }, db),
      refused('INVALID_STATUS_TRANSITION'),
    )
    await assert.rejects(draftService.deleteDraft(SHOP, draft.id, db), refused('INVALID_STATUS_TRANSITION'))
    assert.equal(await stockOf(v), 8, 'one order only')
  })

  test('staff complete it as paid; a prepaid (not COD) draft reads Manual payment', async () => {
    const v = await stocked(1000)
    const c = await fx.customer()
    const draft = await draftService.createDraft(
      SHOP,
      { lines: [{ variantId: v, quantity: 1 }], customerId: c.id, cod: false },
      db,
    )
    const { order } = await draftService.completeDraft(SHOP, draft.id, { markAsPaid: true }, db)
    const o = await orderRow(order.id)
    assert.deepEqual(
      [o.customerId, o.cod, o.paymentMethodName, o.financialStatus],
      [c.id, false, 'Manual payment', 'paid'],
    )
  })

  test('a draft with neither customer nor email is refused, and no order or stock is taken; the buyer’s email from the link fills it in', async () => {
    const v = await stocked(1000)
    const draft = await draftService.createDraft(SHOP, { lines: [{ variantId: v, quantity: 1 }] }, db)
    await assert.rejects(
      draftService.completeDraft(SHOP, draft.id, {}, db),
      refused('CUSTOMER_NOT_FOUND', /customer or an email/),
    )
    const { token } = await draftService.sendInvoice(SHOP, draft.id, db)
    await assert.rejects(draftService.completeByToken(token, { name: 'No Email' }, db), refused('CUSTOMER_NOT_FOUND'))
    assert.equal(await stockOf(v), 10)
    assert.equal((await db.select().from(orders).where(eq(orders.shopId, SHOP))).length, 0)
    const { order } = await draftService.completeByToken(token, { email: ' Buyer@Example.test ' }, db)
    assert.equal((await orderRow(order.id)).email, 'buyer@example.test')
  })

  test('a draft whose item ran out fails whole and stays open', async () => {
    const v = await stocked(1000, 1)
    const draft = await draftService.createDraft(
      SHOP,
      { lines: [{ variantId: v, quantity: 2 }], email: 'a@example.test' },
      db,
    )
    await assert.rejects(draftService.completeDraft(SHOP, draft.id, {}, db), refused('OUT_OF_STOCK'))
    assert.equal((await draftService.getDraft(SHOP, draft.id, db)).status, 'open')
    assert.equal(await stockOf(v), 1)
  })
})

describe('listing, updating and deleting drafts', () => {
  test('lists by status; an update re-checks lines; a draft can be deleted until it is an order', async () => {
    const v = await stocked(1000)
    const one = await draftService.createDraft(
      SHOP,
      { lines: [{ variantId: v, quantity: 1 }], email: 'a@example.test' },
      db,
    )
    const two = await draftService.createDraft(
      SHOP,
      { lines: [{ variantId: v, quantity: 1 }], email: 'b@example.test' },
      db,
    )
    await draftService.sendInvoice(SHOP, two.id, db)
    const page = { limit: 50, offset: 0 }
    assert.equal((await draftService.listDrafts(SHOP, page, db)).total, 2)
    assert.deepEqual(
      (await draftService.listDrafts(SHOP, { ...page, status: 'invoice_sent' }, db)).items.map((d) => d.id),
      [two.id],
    )
    await assert.rejects(
      draftService.updateDraft(SHOP, one.id, { lines: [{ variantId: MISSING, quantity: 1 }] }, db),
      refused('VARIANT_NOT_FOUND'),
    )
    const updated = await draftService.updateDraft(
      SHOP,
      one.id,
      { lines: [{ variantId: v, quantity: 3 }], cod: false },
      db,
    )
    assert.deepEqual([updated.lines, updated.cod], [[{ variantId: v, quantity: 3 }], false])
    assert.equal(await draftService.deleteDraft(SHOP, one.id, db), true)
    await assert.rejects(draftService.getDraft(SHOP, one.id, db), refused('DRAFT_NOT_FOUND'))
  })
})
