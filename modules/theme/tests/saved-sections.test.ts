// Saved sections: a section the merchant kept, to add again on any page of the theme. On PGlite.
import assert from 'node:assert/strict'
import { before, beforeEach, describe, test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shopSavedSections } = await import('../src/theme.schema')
const themes = await import('../src/themes')
const { eq } = await import('drizzle-orm')

const SHOP = 'default'
const section = (heading: string) => ({
  id: 'hero-1',
  type: 'lib-hero',
  settings: { heading },
  blocks: [{ id: 'b1', type: 'quote', settings: { quote: 'Great' } }],
})

before(async () => {
  await prepareDatabase()
})
beforeEach(async () => {
  await db.delete(shopSavedSections).where(eq(shopSavedSections.shopId, SHOP))
})

describe('saved sections', () => {
  test('are kept per theme with their settings and blocks, newest first', async () => {
    await themes.saveSection(SHOP, { themeId: 'maison', name: 'Eid hero', section: section('Eid sale') }, db)
    await new Promise((r) => setTimeout(r, 5))
    await themes.saveSection(SHOP, { themeId: 'maison', name: 'Winter hero', section: section('Winter') }, db)
    await themes.saveSection(SHOP, { themeId: 'shopco', name: 'Other theme', section: section('x') }, db)
    const list = await themes.savedSections(SHOP, 'maison', db)
    assert.deepEqual(
      list.map((s) => s.name),
      ['Winter hero', 'Eid hero'],
    )
    assert.deepEqual(list[1]!.section, section('Eid sale'))
  })

  test('are deleted one at a time, only the shop’s own', async () => {
    const row = await themes.saveSection(SHOP, { themeId: 'maison', name: 'A', section: section('a') }, db)
    assert.equal(await themes.deleteSavedSection('another-shop', row!.id, db), false)
    assert.equal(await themes.deleteSavedSection(SHOP, row!.id, db), true)
    assert.equal(await themes.deleteSavedSection(SHOP, row!.id, db), false)
    assert.equal((await themes.savedSections(SHOP, 'maison', db)).length, 0)
  })

  test(`stop at ${themes.MAX_SAVED_SECTIONS} per theme`, async () => {
    await db.insert(shopSavedSections).values(
      Array.from({ length: themes.MAX_SAVED_SECTIONS }, (_, i) => ({
        shopId: SHOP,
        themeId: 'maison',
        name: `s${i}`,
        section: section(String(i)),
      })),
    )
    assert.equal(await themes.saveSection(SHOP, { themeId: 'maison', name: 'one more', section: section('x') }, db), null)
    assert.ok(await themes.saveSection(SHOP, { themeId: 'shopco', name: 'other theme', section: section('x') }, db))
  })
})
