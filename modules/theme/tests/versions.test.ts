// Version history: every publish keeps what went live; an older version comes back into the draft, never straight to
// buyers. On a real in-memory database (PGlite).
import assert from 'node:assert/strict'
import { before, beforeEach, describe, test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shopThemes, shopThemeVersions } = await import('../src/theme.schema')
const themes = await import('../src/themes')
const { eq } = await import('drizzle-orm')

const SHOP = 'default'
const doc = (title: string) => ({ settings: { title }, pages: {} })
const later = () => new Promise((resolve) => setTimeout(resolve, 5))

before(async () => {
  await prepareDatabase()
})
beforeEach(async () => {
  await db.delete(shopThemes).where(eq(shopThemes.shopId, SHOP))
})

describe('version history', () => {
  test('each publish keeps the published document, newest first', async () => {
    const copy = await themes.create(SHOP, { themeId: 'maison', name: 'Maison', draft: doc('one') }, db)
    await themes.publish(SHOP, copy.id, db)
    await later()
    await themes.saveDraft(SHOP, copy.id, doc('two'), db)
    await themes.publish(SHOP, copy.id, db)
    const list = await themes.versions(SHOP, copy.id, db)
    assert.equal(list?.length, 2)
    const [newest, oldest] = await Promise.all(
      list!.map((v) => db.select().from(shopThemeVersions).where(eq(shopThemeVersions.id, v.id))),
    )
    assert.equal(newest![0]!.document.settings.title, 'two')
    assert.equal(oldest![0]!.document.settings.title, 'one')
  })

  test('restoring puts the version in the draft and leaves the live theme alone', async () => {
    const copy = await themes.create(SHOP, { themeId: 'maison', name: 'Maison', draft: doc('one') }, db)
    await themes.publish(SHOP, copy.id, db)
    const [first] = (await themes.versions(SHOP, copy.id, db))!
    await themes.saveDraft(SHOP, copy.id, doc('two'), db)
    await themes.publish(SHOP, copy.id, db)

    const restored = await themes.restoreVersion(SHOP, copy.id, first!.id, db)
    assert.equal(restored?.draft.settings.title, 'one')
    assert.equal(restored?.published?.settings.title, 'two')
  })

  test('only the newest versions are kept', async () => {
    const copy = await themes.create(SHOP, { themeId: 'maison', name: 'Maison', draft: doc('v0') }, db)
    for (let i = 0; i < themes.THEME_VERSIONS_KEPT + 3; i++) {
      await themes.saveDraft(SHOP, copy.id, doc(`v${i}`), db)
      await themes.publish(SHOP, copy.id, db)
    }
    const list = await themes.versions(SHOP, copy.id, db)
    assert.equal(list?.length, themes.THEME_VERSIONS_KEPT)
  })

  test('another shop’s copy or version is not found', async () => {
    const copy = await themes.create(SHOP, { themeId: 'maison', name: 'Maison', draft: doc('one') }, db)
    await themes.publish(SHOP, copy.id, db)
    const [first] = (await themes.versions(SHOP, copy.id, db))!
    assert.equal(await themes.versions('some-other-shop', copy.id, db), null)
    assert.equal(await themes.restoreVersion('some-other-shop', copy.id, first!.id, db), null)
    assert.equal(await themes.restoreVersion(SHOP, copy.id, '00000000-0000-4000-8000-000000000000', db), null)
  })
})
