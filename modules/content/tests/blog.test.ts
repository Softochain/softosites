// Blog: categories and posts (handles from the title, once per shop), tags, drafts and scheduled posts, sanitized bodies,
// and what the storefront sees (paging, by category, by tag).
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { blogPosts } from '../src/content.schema'

const { db, eq, blogService, SHOP, OTHER_SHOP } = fx
const { ContentError } = await import('../src')

const taken = (e: unknown) => e instanceof ContentError && e.code === 'HANDLE_TAKEN'
const missing = (e: unknown) => e instanceof ContentError && e.code === 'RESOURCE_NOT_FOUND'
const DAY = 86_400_000
const page = { limit: 20, offset: 0 }

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(fx.cleanup)
after(fx.cleanup)

describe('tags', () => {
  test('are trimmed, lowercased, kept once, without empty ones, 30 at most', () => {
    assert.deepEqual(blogService.normalizeTags(['  News ', 'news', 'Summer  Sale', '', '   ']), ['news', 'summer sale'])
    const many = Array.from({ length: 40 }, (_, i) => `Tag ${String(i)}`)
    const kept = blogService.normalizeTags(many)
    assert.equal(kept.length, 30)
    assert.equal(kept[29], 'tag 29')
  })
})

describe('blog categories', () => {
  test('the handle comes from the title; a chosen one is used once per shop', async () => {
    const a = await blogService.createCategory(SHOP, { title: 'News & Updates' }, db)
    const b = await blogService.createCategory(SHOP, { title: 'News & Updates' }, db)
    assert.deepEqual([a.handle, b.handle], ['news-updates', 'news-updates-2'])
    await blogService.createCategory(SHOP, { title: 'Guides', handle: 'how-to' }, db)
    await assert.rejects(blogService.createCategory(SHOP, { title: 'Other', handle: 'how-to' }, db), taken)
    await blogService.createCategory(OTHER_SHOP, { title: 'Guides', handle: 'how-to' }, db)
  })

  test('update changes what is given; another shop’s is null; a handle can’t be another’s', async () => {
    const a = await blogService.createCategory(SHOP, { title: 'A', description: 'First', seo: { title: 'SEO A' } }, db)
    const b = await blogService.createCategory(SHOP, { title: 'B' }, db)
    const changed = await blogService.updateCategory(SHOP, a.id, { title: 'A2' }, db)
    assert.deepEqual([changed?.title, changed?.description, changed?.seoTitle], ['A2', 'First', 'SEO A'])
    assert.equal(await blogService.updateCategory(OTHER_SHOP, a.id, { title: 'No' }, db), null)
    await assert.rejects(blogService.updateCategory(SHOP, b.id, { handle: a.handle }, db), taken)
  })

  test('are listed by title, per shop', async () => {
    await blogService.createCategory(SHOP, { title: 'Zebra' }, db)
    await blogService.createCategory(SHOP, { title: 'Apple' }, db)
    await blogService.createCategory(OTHER_SHOP, { title: 'Mango' }, db)
    assert.deepEqual(
      (await blogService.listCategories(SHOP, db)).map((c) => c.title),
      ['Apple', 'Zebra'],
    )
  })

  test('removing one keeps its posts, without a category', async () => {
    const c = await blogService.createCategory(SHOP, { title: 'Gone' }, db)
    const p = await blogService.create(SHOP, { title: 'Stays', categoryId: c.id }, db)
    assert.equal(p.categoryId, c.id)
    assert.equal(await blogService.removeCategory(OTHER_SHOP, c.id, db), null)
    assert.equal((await blogService.removeCategory(SHOP, c.id, db))?.id, c.id)
    assert.equal((await blogService.getById(SHOP, p.id, db))?.categoryId, null)
    const d = await blogService.createCategory(SHOP, { title: 'Bulk' }, db)
    assert.equal(await blogService.removeCategories(OTHER_SHOP, [d.id], db), 0)
    assert.equal(await blogService.removeCategories(SHOP, [d.id], db), 1)
    assert.equal(await blogService.removeCategories(SHOP, [], db), 0)
  })
})

describe('creating a post', () => {
  test('the handle comes from the title, and a title used before gets -2', async () => {
    const a = await blogService.create(SHOP, { title: 'Hello World' }, db)
    const b = await blogService.create(SHOP, { title: 'Hello World' }, db)
    assert.deepEqual([a.handle, b.handle], ['hello-world', 'hello-world-2'])
    assert.equal((await blogService.create(SHOP, { title: '!!!' }, db)).handle, 'post')
    await assert.rejects(blogService.create(SHOP, { title: 'X', handle: 'hello-world' }, db), taken)
  })

  test('keeps its fields, sanitizes the body and normalises the tags', async () => {
    const c = await blogService.createCategory(SHOP, { title: 'News' }, db)
    const p = await blogService.create(
      SHOP,
      {
        title: 'Launch',
        bodyHtml: '<p>Hi</p><script>alert(1)</script><img src=x onerror=alert(1)>',
        excerpt: '  Short  ',
        imageUrl: 'https://example.test/a.jpg',
        imageAlt: 'A photo',
        authorName: ' Rahim ',
        categoryId: c.id,
        tags: ['Eid', ' eid ', 'Sale'],
        seo: { title: 'Launch day', description: 'All about it' },
      },
      db,
    )
    assert.ok(p.bodyHtml.includes('<p>Hi</p>'))
    assert.ok(!/script|onerror/i.test(p.bodyHtml))
    assert.equal(p.excerpt, 'Short')
    assert.deepEqual([p.imageUrl, p.imageAlt, p.authorName], ['https://example.test/a.jpg', 'A photo', 'Rahim'])
    assert.deepEqual(p.tags, ['eid', 'sale'])
    assert.deepEqual([p.seoTitle, p.seoDescription, p.categoryId], ['Launch day', 'All about it', c.id])
  })

  test('a category of another shop, or none at all, is refused', async () => {
    const elsewhere = await blogService.createCategory(OTHER_SHOP, { title: 'Theirs' }, db)
    await assert.rejects(blogService.create(SHOP, { title: 'X', categoryId: elsewhere.id }, db), missing)
    await assert.rejects(
      blogService.create(SHOP, { title: 'X', categoryId: '00000000-0000-4000-8000-000000000000' }, db),
      missing,
    )
  })

  test('published now by default; a draft has no date; a future date schedules it', async () => {
    const before = Date.now()
    const live = await blogService.create(SHOP, { title: 'Live' }, db)
    assert.ok(live.publishedAt && live.publishedAt.getTime() >= before - 1000)
    assert.equal((await blogService.create(SHOP, { title: 'Draft', published: false }, db)).publishedAt, null)
    const when = new Date(Date.now() + DAY)
    const later = await blogService.create(SHOP, { title: 'Later', publishedAt: when }, db)
    assert.equal(later.publishedAt?.getTime(), when.getTime())
    const drafted = await blogService.create(SHOP, { title: 'D2', published: false, publishedAt: when }, db)
    assert.equal(drafted.publishedAt, null, 'published: false wins')
  })
})

describe('updating a post', () => {
  test('changes only what is given; another shop’s or an unknown one is null', async () => {
    const p = await blogService.create(SHOP, { title: 'Old', bodyHtml: '<p>keep</p>', tags: ['a'] }, db)
    const changed = await blogService.update(SHOP, p.id, { title: 'New', tags: ['B', 'b'] }, db)
    assert.deepEqual([changed?.title, changed?.bodyHtml, changed?.handle], ['New', '<p>keep</p>', p.handle])
    assert.deepEqual(changed?.tags, ['b'])
    assert.equal(await blogService.update(OTHER_SHOP, p.id, { title: 'No' }, db), null)
    assert.equal(await blogService.update(SHOP, '00000000-0000-4000-8000-000000000000', { title: 'No' }, db), null)
  })

  test('the body is sanitized on update; the category can be cleared', async () => {
    const c = await blogService.createCategory(SHOP, { title: 'Cat' }, db)
    const p = await blogService.create(SHOP, { title: 'Body', categoryId: c.id }, db)
    const changed = await blogService.update(SHOP, p.id, { bodyHtml: '<a href="javascript:alert(1)">x</a>' }, db)
    assert.ok(!/javascript:/i.test(changed!.bodyHtml))
    assert.equal((await blogService.update(SHOP, p.id, { categoryId: null }, db))?.categoryId, null)
  })

  test('publishing keeps a live post’s date; unpublishing clears it; a date reschedules', async () => {
    const p = await blogService.create(SHOP, { title: 'Toggle' }, db)
    assert.equal(
      (await blogService.update(SHOP, p.id, { published: true }, db))?.publishedAt?.getTime(),
      p.publishedAt?.getTime(),
    )
    assert.equal((await blogService.update(SHOP, p.id, { published: false }, db))?.publishedAt, null)
    assert.equal((await blogService.update(SHOP, p.id, { title: 'Still draft' }, db))?.publishedAt, null)
    const when = new Date(Date.now() + 2 * DAY)
    assert.equal(
      (await blogService.update(SHOP, p.id, { publishedAt: when }, db))?.publishedAt?.getTime(),
      when.getTime(),
    )
    assert.equal((await blogService.update(SHOP, p.id, { publishedAt: null }, db))?.publishedAt, null)
  })

  test('a handle can be changed, but not to another post’s', async () => {
    const a = await blogService.create(SHOP, { title: 'One' }, db)
    const b = await blogService.create(SHOP, { title: 'Two' }, db)
    assert.equal((await blogService.update(SHOP, a.id, { handle: 'renamed' }, db))?.handle, 'renamed')
    await assert.rejects(blogService.update(SHOP, b.id, { handle: 'renamed' }, db), taken)
  })
})

describe('reading posts', () => {
  test('the admin sees every post of the shop, newest first', async () => {
    const a = await blogService.create(SHOP, { title: 'First' }, db)
    const b = await blogService.create(SHOP, { title: 'Second', published: false }, db)
    await db
      .update(blogPosts)
      .set({ createdAt: new Date('2026-01-01') })
      .where(eq(blogPosts.id, a.id))
    await db
      .update(blogPosts)
      .set({ createdAt: new Date('2026-01-02') })
      .where(eq(blogPosts.id, b.id))
    await blogService.create(OTHER_SHOP, { title: 'Elsewhere' }, db)
    assert.deepEqual(
      (await blogService.list(SHOP, db)).map((p) => p.id),
      [b.id, a.id],
    )
    assert.equal(await blogService.getById(OTHER_SHOP, a.id, db), null)
  })

  test('the storefront sees live posts only, newest first, with their category', async () => {
    const c = await blogService.createCategory(SHOP, { title: 'News' }, db)
    const old = await blogService.create(SHOP, { title: 'Old', publishedAt: new Date(Date.now() - 2 * DAY) }, db)
    const fresh = await blogService.create(SHOP, { title: 'Fresh', categoryId: c.id }, db)
    await blogService.create(SHOP, { title: 'Draft', published: false }, db)
    const later = await blogService.create(SHOP, { title: 'Later', publishedAt: new Date(Date.now() + DAY) }, db)
    const listed = await blogService.listPublished(SHOP, page, db)
    assert.deepEqual(
      listed.map((p) => p.id),
      [fresh.id, old.id],
    )
    assert.deepEqual(listed[0]?.category, { id: c.id, handle: c.handle, title: 'News' })
    assert.equal(listed[1]?.category, null)
    assert.equal((await blogService.getPublishedByHandle(SHOP, fresh.handle, db))?.category?.handle, c.handle)
    assert.equal(await blogService.getPublishedByHandle(SHOP, later.handle, db), null)
    assert.equal(await blogService.getPublishedByHandle(OTHER_SHOP, fresh.handle, db), null)
    assert.deepEqual(
      (await blogService.allPublished(SHOP, db)).map((p) => p.handle),
      [fresh.handle, old.handle],
    )
  })

  test('by category handle and by tag; an unknown category has none', async () => {
    const news = await blogService.createCategory(SHOP, { title: 'News' }, db)
    const a = await blogService.create(SHOP, { title: 'A', categoryId: news.id, tags: ['Eid'] }, db)
    const b = await blogService.create(SHOP, { title: 'B', tags: ['eid', 'sale'] }, db)
    await blogService.create(SHOP, { title: 'C' }, db)
    const ids = async (opts: { category?: string; tag?: string }) =>
      (await blogService.listPublished(SHOP, { ...page, ...opts }, db)).map((p) => p.id).sort()
    assert.deepEqual(await ids({ category: news.handle }), [a.id])
    assert.deepEqual(await ids({ category: 'nope' }), [])
    assert.deepEqual(await ids({ tag: 'EID' }), [a.id, b.id].sort())
    assert.deepEqual(await ids({ tag: 'sale' }), [b.id])
    assert.deepEqual(await ids({ category: news.handle, tag: 'sale' }), [])
  })

  test('the published list pages through', async () => {
    const made = []
    for (let i = 0; i < 3; i++) {
      made.push(
        (await blogService.create(SHOP, { title: `P${String(i)}`, publishedAt: new Date(2026, 0, i + 1) }, db)).id,
      )
    }
    const newest = made.reverse()
    assert.deepEqual(
      (await blogService.listPublished(SHOP, { limit: 2, offset: 0 }, db)).map((p) => p.id),
      newest.slice(0, 2),
    )
    assert.deepEqual(
      (await blogService.listPublished(SHOP, { limit: 2, offset: 2 }, db)).map((p) => p.id),
      newest.slice(2),
    )
  })
})

describe('removing a post', () => {
  test('one, then many; only this shop’s', async () => {
    const p = await blogService.create(SHOP, { title: 'Bye' }, db)
    assert.equal(await blogService.remove(OTHER_SHOP, p.id, db), null)
    assert.equal((await blogService.remove(SHOP, p.id, db))?.id, p.id)
    assert.equal(await blogService.remove(SHOP, p.id, db), null)
    const a = await blogService.create(SHOP, { title: 'A bulk' }, db)
    const b = await blogService.create(SHOP, { title: 'B bulk' }, db)
    assert.equal(await blogService.removeMany(OTHER_SHOP, [a.id, b.id], db), 0)
    assert.equal(await blogService.removeMany(SHOP, [a.id, b.id], db), 2)
    assert.equal(await blogService.removeMany(SHOP, [], db), 0)
  })
})
