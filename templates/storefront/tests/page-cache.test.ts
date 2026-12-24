// The storefront's page cache: what is cached for whom, how keys are made, stale-while-revalidate, purge and its token
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, test } from 'node:test'
import {
  CACHEABLE_HEADER,
  DEFAULTS,
  PageCache,
  SHOP_HEADER,
  authorizedPurge,
  cacheHeaders,
  cacheKey,
  purgeToken,
  responseFor,
  sharedCacheControl,
  stripInternal,
  toCached,
} from '../src/core/page-cache'
import type { ThemePage } from '../src/core/theme'

const req = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  new Request(`https://shop.test${path}`, {
    ...init,
    headers: { ...(init.cookie && { cookie: init.cookie }), ...(init.headers as Record<string, string>) },
  })
const key = (path: string, init?: RequestInit & { cookie?: string }) => cacheKey(req(path, init), 'Shop.Test')

describe('cacheKey: what may be served from the cache', () => {
  test('catalog pages are cached, per host', () => {
    assert.equal(key('/'), 'shop.test|/|shopnex_language=&shopnex_country=')
    assert.notEqual(cacheKey(req('/'), 'a.test'), cacheKey(req('/'), 'b.test'))
  })
  test('never: personal pages, the API, writes, preview, signed-in customers', () => {
    for (const path of [
      '/account',
      '/account/orders/1',
      '/cart',
      '/checkout/x',
      '/api/files/a',
      '/admin',
      '/shopnex/cache/purge',
      '/localization',
    ])
      assert.equal(key(path), null, path)
    assert.equal(key('/', { method: 'POST' }), null)
    assert.equal(key('/products/a?shopnex_preview=tok'), null)
    assert.equal(key('/', { cookie: 'shopnex_customer=abc; other=1' }), null)
    assert.equal(key('/', { headers: { authorization: 'Bearer x' } }), null)
    assert.equal(key(`/search?q=${'a'.repeat(600)}`), null)
  })
  test('the same query in any order is one key; another query is another page', () => {
    assert.equal(key('/collections/a?sort=price&tag=x'), key('/collections/a?tag=x&sort=price'))
    assert.notEqual(key('/collections/a?after=2'), key('/collections/a'))
    assert.notEqual(key('/products/a?variant=1'), key('/products/a?variant=2'))
  })
  test('varies by the language and country the visitor chose, ignoring other cookies and junk values', () => {
    const bn = key('/', { cookie: 'shopnex_language=bn; _ga=1' })
    assert.notEqual(bn, key('/'))
    assert.equal(bn, key('/', { cookie: 'shopnex_language=BN; _fbp=2' }))
    assert.equal(key('/', { cookie: 'shopnex_language=<script>' }), key('/'))
    assert.notEqual(key('/', { cookie: 'shopnex_country=BD' }), key('/', { cookie: 'shopnex_country=US' }))
  })
})

describe('cacheHeaders: what render() lets caches keep', () => {
  const index = { template: 'index' } as ThemePage
  test('shared pages: public with a short s-maxage and stale-while-revalidate, marked for the page cache', () => {
    const h = cacheHeaders(index, { preview: false }, 'shop1')
    assert.equal(h['cache-control'], sharedCacheControl())
    assert.match(h['cache-control']!, /^public, max-age=0, s-maxage=\d+, stale-while-revalidate=\d+$/)
    assert.equal(h[CACHEABLE_HEADER], '1')
    assert.equal(h[SHOP_HEADER], 'shop1')
  })
  test('account pages and the preview: private, no-store; the preview is noindex', () => {
    assert.deepEqual(cacheHeaders({ template: 'account' } as ThemePage, { preview: false }, 's'), {
      'cache-control': 'private, no-store',
    })
    const preview = cacheHeaders(index, { preview: true }, 's')
    assert.equal(preview['cache-control'], 'private, no-store')
    assert.equal(preview['x-robots-tag'], 'noindex')
    assert.equal(preview[CACHEABLE_HEADER], undefined)
  })
  test('a builder preview address (p<project>.<platform>): no shared-cache time, still kept by the page cache', () => {
    const h = cacheHeaders(index, { preview: false }, 'shop1', 'p10114.aisitebuilder.softochain.com')
    assert.equal(h['cache-control'], 'private, no-cache')
    assert.equal(h[CACHEABLE_HEADER], '1')
    assert.equal(h[SHOP_HEADER], 'shop1')
    assert.equal(cacheHeaders(index, { preview: false }, 'shop1', 'shop.example.com')['cache-control'], sharedCacheControl())
    assert.equal(cacheHeaders(index, { preview: false }, 'shop1', 'pizza.example.com')['cache-control'], sharedCacheControl())
  })
  test('no shop: nothing to mark', () => assert.deepEqual(cacheHeaders(index, { preview: false }, null), {}))
})

const page = (status = 200, headers: Record<string, string> = {}) =>
  new Response('<html>hi</html>', {
    status,
    headers: { 'content-type': 'text/html', [CACHEABLE_HEADER]: '1', [SHOP_HEADER]: 'shop1', ...headers },
  })

describe('toCached / responseFor', () => {
  test('stores marked 200/404 pages without the internal headers', async () => {
    const stored = await toCached(page(), 'Shop.Test')
    assert.ok(stored)
    assert.equal(stored.shopId, 'shop1')
    assert.equal(stored.host, 'shop.test')
    assert.ok(!stored.headers.some(([n]) => n === CACHEABLE_HEADER || n === SHOP_HEADER))
    assert.ok(await toCached(page(404), 'shop.test'))
  })
  test('never stores unmarked pages, errors, closed shops or pages that set a cookie', async () => {
    assert.equal(await toCached(new Response('x'), 'h'), null)
    assert.equal(await toCached(page(500), 'h'), null)
    assert.equal(await toCached(page(403), 'h'), null)
    assert.equal(await toCached(page(410), 'h'), null)
    assert.equal(await toCached(page(200, { 'set-cookie': 'a=1' }), 'h'), null)
  })
  test('answers 304 when the browser has this copy, with the ETag', async () => {
    const stored = { ...(await toCached(page(), 'h'))!, storedAt: Date.now(), bytes: 0 }
    const full = responseFor(req('/'), stored, 'HIT')
    assert.equal(full.status, 200)
    assert.equal(await full.text(), '<html>hi</html>')
    assert.equal(full.headers.get('x-cache'), 'HIT')
    const again = responseFor(req('/', { headers: { 'if-none-match': stored.etag } }), stored, 'HIT')
    assert.equal(again.status, 304)
    assert.equal(again.headers.get('etag'), stored.etag)
  })
  test('a response that is not stored loses the markers and becomes private', () => {
    const out = stripInternal(page())
    assert.equal(out.headers.get(CACHEABLE_HEADER), null)
    assert.equal(out.headers.get(SHOP_HEADER), null)
    assert.equal(out.headers.get('cache-control'), 'private, no-cache')
    const plain = new Response('x', { headers: { 'cache-control': 'no-store' } })
    assert.equal(stripInternal(plain), plain)
  })
})

describe('PageCache', () => {
  const entry = (shopId: string, host = 'a.test') => ({
    status: 200,
    headers: [] as [string, string][],
    body: new Uint8Array(10),
    etag: 'W/"x"',
    shopId,
    host,
  })
  test('fresh, then stale (served while it is refreshed), then gone', () => {
    let now = 0
    const cache = new PageCache({ ...DEFAULTS, freshMs: 100, staleMs: 1000 }, () => now)
    cache.set('k', entry('s'))
    assert.equal(cache.get('k')?.fresh, true)
    now = 500
    assert.equal(cache.get('k')?.fresh, false)
    assert.equal(cache.claimRefresh('k'), true)
    assert.equal(cache.claimRefresh('k'), false, 'one refresh at a time')
    cache.releaseRefresh('k')
    now = 2000
    assert.equal(cache.get('k'), undefined)
    assert.equal(cache.size, 0)
  })
  test('purges one shop on every host, a host, or everything', () => {
    const cache = new PageCache()
    cache.set('1', entry('s1', 's1.test'))
    cache.set('2', entry('s1', 'custom.test'))
    cache.set('3', entry('s2', 's2.test'))
    assert.equal(cache.purge({ shopId: 's1' }), 2)
    assert.equal(cache.get('3')?.page.shopId, 's2')
    cache.set('4', entry('s3', 'S3.test'))
    assert.equal(cache.purge({ host: 's3.TEST' }), 1)
    assert.equal(cache.purge(), 1)
    assert.equal(cache.size, 0)
  })
  test('keeps at most maxEntries, dropping the least recently used', () => {
    const cache = new PageCache({ ...DEFAULTS, maxEntries: 2 })
    cache.set('a', entry('s'))
    cache.set('b', entry('s'))
    cache.get('a')
    cache.set('c', entry('s'))
    assert.ok(cache.get('a'))
    assert.equal(cache.get('b'), undefined)
    assert.ok(cache.get('c'))
  })
})

describe('purge token', () => {
  test('the configured token, else one derived from SHOPNEX_SECRET (as ShopNex derives it), else none', () => {
    assert.equal(purgeToken({ STOREFRONT_PURGE_TOKEN: 't', SHOPNEX_SECRET: 's' }), 't')
    assert.equal(
      purgeToken({ SHOPNEX_SECRET: 's' }),
      createHash('sha256').update('shopnex-storefront-purge:s').digest('hex'),
    )
    assert.equal(purgeToken({}), null)
  })
  test('only the exact bearer token is accepted', () => {
    assert.equal(authorizedPurge('Bearer secret', 'secret'), true)
    assert.equal(authorizedPurge('secret', 'secret'), true)
    assert.equal(authorizedPurge('Bearer secreT', 'secret'), false)
    assert.equal(authorizedPurge('Bearer secret2', 'secret'), false)
    assert.equal(authorizedPurge(null, 'secret'), false)
    assert.equal(authorizedPurge('Bearer x', null), false)
  })
})
