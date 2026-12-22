// WS-6: rule-based collections, inventory policy and low-stock, the bulk editor, facets, and the Shopify CSV round trip.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db, productService, collectionService, variantService, CatalogError, SHOP } = fx
const { autoCollections, productCsv } = await import('../src')
const { parseCsv, serializeCsv, toCsv, parseProducts, centsToDecimal, decimalToCents } = await import('../src/csv')
const refused = (code: string) => (e: unknown) => e instanceof CatalogError && e.code === code

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

const facts = (p: Partial<import('../src/auto-collections').ProductFacts> = {}) => ({
  title: 'Blue shirt',
  tags: ['summer'],
  vendor: 'Acme',
  type: 'Shirts',
  status: 'active',
  prices: [2000],
  compareAt: [],
  stock: 10,
  ...p,
})
const detail = async (id: string) => (await productService.withDetails([(await productService.getById(SHOP, id, db))!], db))[0]!
const members = async (id: string) => (await collectionService.listProducts(SHOP, id, db)).map((p) => p.title).sort()

describe('collection rules', () => {
  const { matchesRules, validateRules } = autoCollections
  test('all vs any, text and number operators', () => {
    const all = { match: 'all' as const, conditions: [{ field: 'tag' as const, operator: 'equals' as const, value: 'summer' }, { field: 'price' as const, operator: 'less_than' as const, value: '30' }] }
    assert.equal(matchesRules(all, facts()), true)
    assert.equal(matchesRules(all, facts({ prices: [5000] })), false)
    assert.equal(matchesRules({ ...all, match: 'any' }, facts({ prices: [5000] })), true)
    assert.equal(matchesRules({ match: 'all', conditions: [{ field: 'title', operator: 'contains', value: 'SHIRT' }] }, facts()), true)
    assert.equal(matchesRules({ match: 'all', conditions: [{ field: 'vendor', operator: 'not_equals', value: 'Acme' }] }, facts()), false)
    assert.equal(matchesRules({ match: 'all', conditions: [{ field: 'stock', operator: 'equals', value: '0' }] }, facts({ stock: 0 })), true)
  })
  test('refuses rules that make no sense', () => {
    assert.throws(() => validateRules({ match: 'all', conditions: [] }), refused('INVALID_RULES'))
    assert.throws(() => validateRules({ match: 'all', conditions: [{ field: 'price', operator: 'contains', value: '3' }] }), refused('INVALID_RULES'))
    assert.throws(() => validateRules({ match: 'all', conditions: [{ field: 'price', operator: 'greater_than', value: 'abc' }] }), refused('INVALID_RULES'))
  })
  test('members follow products as they are created and edited; manual add and remove are refused', async () => {
    const rules = { match: 'all' as const, conditions: [{ field: 'tag' as const, operator: 'equals' as const, value: 'sale' }] }
    const c = await collectionService.create(SHOP, { title: 'Sale', rules }, db)
    const a = await productService.create(SHOP, { title: 'A', tags: ['sale'], priceCents: 100 }, db)
    const b = await productService.create(SHOP, { title: 'B', priceCents: 100 }, db)
    assert.deepEqual(await members(c.id), ['A'])
    await productService.update(SHOP, b.id, { tags: ['sale'] }, db)
    await productService.update(SHOP, a.id, { tags: [] }, db)
    assert.deepEqual(await members(c.id), ['B'])
    await assert.rejects(collectionService.addProduct(SHOP, c.id, a.id, db), refused('AUTOMATIC_COLLECTION'))
    await assert.rejects(collectionService.removeProduct(SHOP, c.id, b.id, db), refused('AUTOMATIC_COLLECTION'))
  })
  test('existing products are picked up on create, and setting rules to null makes it manual', async () => {
    await productService.create(SHOP, { title: 'Cheap', priceCents: 500 }, db)
    await productService.create(SHOP, { title: 'Dear', priceCents: 9000 }, db)
    const c = await collectionService.create(SHOP, { title: 'Under 10', rules: { match: 'all', conditions: [{ field: 'price', operator: 'less_than', value: '10' }] } }, db)
    assert.deepEqual(await members(c.id), ['Cheap'])
    await collectionService.update(SHOP, c.id, { rules: null }, db)
    const dear = (await productService.list(SHOP, { limit: 10, offset: 0 }, db)).find((p) => p.title === 'Dear')!
    await collectionService.addProduct(SHOP, c.id, dear.id, db)
    assert.deepEqual(await members(c.id), ['Cheap', 'Dear'])
  })
  test('a variant price change moves the product in and out', async () => {
    const c = await collectionService.create(SHOP, { title: 'Cheap', rules: { match: 'all', conditions: [{ field: 'price', operator: 'less_than', value: '10' }] } }, db)
    const p = await productService.create(SHOP, { title: 'P', priceCents: 500 }, db)
    assert.deepEqual(await members(c.id), ['P'])
    await variantService.update(SHOP, p.variants[0]!.id, { priceCents: 5000 }, db)
    assert.deepEqual(await members(c.id), [])
  })
})

describe('inventory policy and low stock', () => {
  const stocked = (inventoryPolicy: 'deny' | 'continue', qty = 1, extra = {}) =>
    productService.create(SHOP, { title: `P-${inventoryPolicy}-${qty}`, variants: [{ options: {}, priceCents: 100, inventoryQuantity: qty, inventoryPolicy, ...extra }] }, db)
  test('deny refuses to sell past stock; continue lets stock go negative', async () => {
    const d = await stocked('deny')
    const c = await stocked('continue')
    assert.equal(await variantService.reserveStock(SHOP, d.variants[0]!.id, 2, db), false)
    assert.equal(await variantService.reserveStock(SHOP, c.variants[0]!.id, 3, db), true)
    const after = await detail(c.id)
    assert.equal(after.variants[0]!.inventoryQuantity, -2)
  })
  test('a sold out variant on continue still counts as available', async () => {
    const c = await stocked('continue', 0)
    const d = await stocked('deny', 0)
    const ids = (await productService.list(SHOP, { limit: 10, offset: 0, available: true } as never, db)).map((p) => p.id)
    assert.ok(ids.includes(c.id))
    assert.ok(!ids.includes(d.id))
  })
  test('low stock lists tracked variants at or under the threshold, own or default', async () => {
    await stocked('deny', 2)
    await stocked('deny', 50)
    await stocked('deny', 8, { lowStockThreshold: 10 })
    await productService.create(SHOP, { title: 'Untracked', variants: [{ options: {}, priceCents: 100, inventoryQuantity: null }] }, db)
    const r = await variantService.lowStock(SHOP, { limit: 10, offset: 0 }, db)
    assert.equal(r.total, 2)
    assert.deepEqual(r.items.map((i) => i.inventoryQuantity).sort((a, b) => a - b), [2, 8])
  })
  test('facets carry options and availability', async () => {
    await productService.create(SHOP, { title: 'Tee', options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ options: { Size: 'S' }, priceCents: 100, inventoryQuantity: 1 }, { options: { Size: 'M' }, priceCents: 100, inventoryQuantity: 0 }] }, db)
    await productService.create(SHOP, { title: 'Gone', variants: [{ options: {}, priceCents: 100, inventoryQuantity: 0 }] }, db)
    const f = await productService.facets(SHOP, { status: 'active' } as never, db)
    assert.deepEqual(f.options, [{ name: 'Size', values: [{ value: 'S', count: 1 }, { value: 'M', count: 1 }] }])
    assert.deepEqual(f.availability, { inStock: 1, outOfStock: 1 })
  })
})

describe('bulk editor', () => {
  test('updates price, stock and status for many rows, and is all or nothing', async () => {
    const a = await productService.create(SHOP, { title: 'A', priceCents: 100 }, db)
    const b = await productService.create(SHOP, { title: 'B', priceCents: 200 }, db)
    const [va, vb] = [a.variants[0]!.id, b.variants[0]!.id]
    await variantService.bulkUpdate(SHOP, [{ variantId: va, priceCents: 150, inventoryQuantity: 7 }, { variantId: vb, status: 'draft' }], db)
    const A = await detail(a.id)
    assert.equal(A.variants[0]!.priceCents, 150)
    assert.equal(A.variants[0]!.inventoryQuantity, 7)
    assert.equal((await detail(b.id)).status, 'draft')
    await assert.rejects(
      variantService.bulkUpdate(SHOP, [{ variantId: va, priceCents: 999 }, { variantId: '00000000-0000-4000-8000-000000000000', priceCents: 1 }], db),
    )
    assert.equal((await detail(a.id)).variants[0]!.priceCents, 150)
    await assert.rejects(variantService.bulkUpdate(SHOP, [{ variantId: va, priceCents: -5 }], db))
  })
})

describe('Shopify CSV', () => {
  test('parser handles quotes, commas, newlines and CRLF; serializer round trips', () => {
    const rows = [['a', 'b,c', 'd"e', 'line\nbreak', '']]
    assert.deepEqual(parseCsv(serializeCsv(rows)), rows)
    assert.deepEqual(parseCsv('x,y\r\n1,2\r\n'), [['x', 'y'], ['1', '2']])
  })
  test('money conversion', () => {
    assert.equal(centsToDecimal(1999), '19.99')
    assert.equal(centsToDecimal(5), '0.05')
    assert.equal(decimalToCents('19.99'), 1999)
    assert.equal(decimalToCents('abc'), null)
  })
  test('missing required columns are reported, bad prices become problems', () => {
    assert.ok(parseProducts('Foo\n1').missingColumns.length > 0)
  })
  test('export then import into an empty shop gives back the same products and variants, and a second import updates', async () => {
    await productService.create(SHOP, {
      title: 'Tee, "classic"',
      vendor: 'Acme',
      productType: 'Shirts',
      tags: ['a', 'b'],
      options: [{ name: 'Size', values: ['S', 'M'] }],
      variants: [
        { options: { Size: 'S' }, priceCents: 1999, compareAtPriceCents: 2500, sku: 'T-S', inventoryQuantity: 4, barcode: '123', weightGrams: 200 },
        { options: { Size: 'M' }, priceCents: 2099, sku: 'T-M', inventoryQuantity: 0, inventoryPolicy: 'continue' },
      ],
      images: [{ url: 'https://x.test/1.png', alt: 'one' }, { url: 'https://x.test/2.png', alt: null }],
    } as never, db)
    const csv = await productCsv.exportCsv(SHOP, db)
    await fx.cleanup()
    const r = await productCsv.importCsv(SHOP, csv, db)
    assert.deepEqual(r, { created: 1, updated: 0, problems: [] })
    const again = await productCsv.exportCsv(SHOP, db)
    assert.equal(again, csv)
    const r2 = await productCsv.importCsv(SHOP, csv, db)
    assert.deepEqual({ c: r2.created, u: r2.updated, p: r2.problems.length }, { c: 0, u: 1, p: 0 })
    assert.equal((await productService.list(SHOP, { limit: 10, offset: 0 }, db)).length, 1)
  })
  test('one bad product does not stop the others', async () => {
    const csv = toCsv([])
    const header = csv.split('\n')[0]!
    const cols = header.split(',')
    const row = (handle: string, price: string) => cols.map((c) => ({ Handle: handle, Title: handle, 'Variant Price': price, Status: 'active', Published: 'true' } as Record<string, string>)[c] ?? '').join(',')
    const r = await productCsv.importCsv(SHOP, [header, row('good', '10.00'), row('bad', 'oops')].join('\n') + '\n', db)
    assert.equal(r.created, 1)
    assert.equal(r.problems.length, 1)
    assert.equal(r.problems[0]!.handle, 'bad')
  })
})
