// The public Storefront API for the blog: live articles only (newest first, by category or tag, paged), one by handle, and
// the categories. Through the real router with an in-memory database, the way a storefront calls it.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { ORPCError } from '@orpc/server'
import * as fx from './fixtures'

const { db, sf, run, SHOP } = fx
const { inArray } = await import('drizzle-orm')
const { blogService } = await import('@shopnex/content')
const { blogCategories, blogPosts } = await import('@shopnex/content/schema')

const refused = (code: string) => (e: unknown) => e instanceof ORPCError && e.code === code
type Article = Record<string, any> & { handle: string }
type Connection = { nodes: Article[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
const handles = (c: Connection) => c.nodes.map((n) => n.handle)

async function clean() {
  await db.delete(blogPosts).where(inArray(blogPosts.shopId, [SHOP, fx.OTHER_SHOP]))
  await db.delete(blogCategories).where(inArray(blogCategories.shopId, [SHOP, fx.OTHER_SHOP]))
}

before(fx.setup)
beforeEach(clean)
after(clean)

describe('blog articles', () => {
  test('only live ones, newest first, in the Storefront API shape', async () => {
    const news = await blogService.createCategory(SHOP, { title: 'News', handle: 'news' }, db)
    await blogService.create(
      SHOP,
      {
        title: 'Old',
        handle: 'old',
        publishedAt: new Date(Date.now() - 86_400_000),
        bodyHtml: '<p>Old <b>body</b></p>',
      },
      db,
    )
    await blogService.create(
      SHOP,
      {
        title: 'Fresh',
        handle: 'fresh',
        excerpt: 'Hand written',
        imageUrl: '/api/files/a.jpg',
        imageAlt: 'A',
        authorName: 'Rahim',
        categoryId: news.id,
        tags: ['Eid'],
        seo: { title: 'Fresh!' },
      },
      db,
    )
    await blogService.create(SHOP, { title: 'Draft', handle: 'draft', published: false }, db)
    await blogService.create(
      SHOP,
      { title: 'Later', handle: 'later', publishedAt: new Date(Date.now() + 86_400_000) },
      db,
    )

    const list = await run<Connection>(sf.articles!.list, { first: 20 })
    assert.deepEqual(handles(list), ['fresh', 'old'])
    const fresh = await run<Article>(sf.articles!.getByHandle, { handle: 'fresh' })
    assert.deepEqual(
      [fresh.title, fresh.excerpt, fresh.authorName, fresh.tags, fresh.seo, fresh.category],
      [
        'Fresh',
        'Hand written',
        'Rahim',
        ['eid'],
        { title: 'Fresh!', description: null },
        { id: news.id, handle: 'news', title: 'News' },
      ],
    )
    assert.deepEqual(fresh.image, { id: null, url: '/api/files/a.jpg', altText: 'A', width: null, height: null })
    assert.equal(typeof fresh.publishedAt, 'string')
    const old = await run<Article>(sf.articles!.getByHandle, { handle: 'old' })
    assert.deepEqual(
      [old.excerpt, old.image, old.category],
      ['Old body', null, null],
      'the excerpt falls back to the body',
    )
    await assert.rejects(run(sf.articles!.getByHandle, { handle: 'draft' }), refused('NOT_FOUND'))
    await assert.rejects(run(sf.articles!.getByHandle, { handle: 'later' }), refused('NOT_FOUND'))
    await assert.rejects(run(sf.articles!.getByHandle, { handle: 'nope' }), refused('NOT_FOUND'))
  })

  test('by category, by tag, and paged', async () => {
    const news = await blogService.createCategory(SHOP, { title: 'News', handle: 'news' }, db)
    for (let i = 0; i < 3; i++) {
      await blogService.create(
        SHOP,
        {
          title: `P${String(i)}`,
          handle: `p${String(i)}`,
          publishedAt: new Date(2026, 0, i + 1),
          categoryId: i === 0 ? news.id : null,
          tags: i === 2 ? ['sale'] : [],
        },
        db,
      )
    }
    assert.deepEqual(handles(await run<Connection>(sf.articles!.list, { first: 20, category: 'news' })), ['p0'])
    assert.deepEqual(handles(await run<Connection>(sf.articles!.list, { first: 20, tag: 'Sale' })), ['p2'])
    const first = await run<Connection>(sf.articles!.list, { first: 2 })
    assert.deepEqual([handles(first), first.pageInfo.hasNextPage], [['p2', 'p1'], true])
    const next = await run<Connection>(sf.articles!.list, { first: 2, after: first.pageInfo.endCursor })
    assert.deepEqual([handles(next), next.pageInfo.hasNextPage], [['p0'], false])
  })
})

describe('blog categories', () => {
  test('listed by title, and one by handle', async () => {
    await blogService.createCategory(SHOP, { title: 'Zebra', handle: 'zebra' }, db)
    await blogService.createCategory(SHOP, { title: 'Apple', handle: 'apple', description: 'Fruit' }, db)
    const list = await run<Article[]>(sf.blogCategories!.list)
    assert.deepEqual(
      list.map((c) => c.handle),
      ['apple', 'zebra'],
    )
    const apple = await run<Article>(sf.blogCategories!.getByHandle, { handle: 'apple' })
    assert.deepEqual([apple.title, apple.description], ['Apple', 'Fruit'])
    await assert.rejects(run(sf.blogCategories!.getByHandle, { handle: 'nope' }), refused('NOT_FOUND'))
  })
})
