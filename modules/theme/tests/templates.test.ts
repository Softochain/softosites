// Template assignments: which alternate template renders a product, collection or page. Shop-wide, one per item,
// null puts an item back on the default. On a real in-memory database (PGlite).
import assert from 'node:assert/strict'
import { before, beforeEach, describe, test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shopTemplateAssignments } = await import('../src/theme.schema')
const themes = await import('../src/themes')
const { eq } = await import('drizzle-orm')

const SHOP = 'default'

before(async () => {
  await prepareDatabase()
})
beforeEach(async () => {
  await db.delete(shopTemplateAssignments).where(eq(shopTemplateAssignments.shopId, SHOP))
})

describe('template assignments', () => {
  test('an item without one uses the default', async () => {
    assert.equal(await themes.templateFor(SHOP, 'product', 'p1', db), null)
  })

  test('assigns to several items and reads each back', async () => {
    assert.equal(await themes.assignTemplate(SHOP, 'product', ['p1', 'p2', 'p2'], 'product-offer', db), 2)
    assert.equal(await themes.templateFor(SHOP, 'product', 'p1', db), 'product-offer')
    assert.equal(await themes.templateFor(SHOP, 'product', 'p2', db), 'product-offer')
    const items = await themes.templateAssignments(SHOP, 'product-offer', db)
    assert.deepEqual(items.map((i) => i.resourceId).sort(), ['p1', 'p2'])
  })

  test('an item has one template: assigning another replaces it', async () => {
    await themes.assignTemplate(SHOP, 'product', ['p1'], 'product-offer', db)
    await themes.assignTemplate(SHOP, 'product', ['p1'], 'product-bundle', db)
    assert.equal(await themes.templateFor(SHOP, 'product', 'p1', db), 'product-bundle')
    assert.deepEqual(await themes.templateAssignments(SHOP, 'product-offer', db), [])
    assert.deepEqual(await themes.templateAssignmentsOf(SHOP, 'product', db), [
      { resourceId: 'p1', template: 'product-bundle' },
    ])
  })

  test('null puts items back on the default', async () => {
    await themes.assignTemplate(SHOP, 'collection', ['c1', 'c2'], 'collection-sale', db)
    assert.equal(await themes.assignTemplate(SHOP, 'collection', ['c1'], null, db), 1)
    assert.equal(await themes.templateFor(SHOP, 'collection', 'c1', db), null)
    assert.equal(await themes.templateFor(SHOP, 'collection', 'c2', db), 'collection-sale')
  })

  test('kinds of item and shops are apart', async () => {
    await themes.assignTemplate(SHOP, 'page', ['same-id'], 'page-faq', db)
    assert.equal(await themes.templateFor(SHOP, 'product', 'same-id', db), null)
    assert.equal(await themes.templateFor('other-shop', 'page', 'same-id', db), null)
    assert.deepEqual(await themes.templateAssignmentsOf(SHOP, 'collection', db), [])
  })

  test('nothing to assign changes nothing', async () => {
    assert.equal(await themes.assignTemplate(SHOP, 'product', [], 'product-offer', db), 0)
  })
})
