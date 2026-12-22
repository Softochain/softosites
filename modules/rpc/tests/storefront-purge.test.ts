// Telling the storefront to drop a shop's cached pages after a change: where, with which token, debounced, never failing
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, describe, test } from 'node:test'
import {
  afterAdminRoute,
  purgeStorefront,
  purgeStorefrontNow,
  setStorefrontPurgeSender,
  storefrontPurgeToken,
  storefrontPurgeUrl,
} from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const sent: { url: string; init: RequestInit }[] = []
setStorefrontPurgeSender(async (url, init) => {
  sent.push({ url, init })
})
const saved = { ...process.env }
afterEach(() => {
  sent.length = 0
  process.env = { ...saved }
})

describe('storefront purge settings', () => {
  test('token: the configured one, else derived from SHOPNEX_SECRET (as the storefront derives it), else off', () => {
    assert.equal(storefrontPurgeToken({ STOREFRONT_PURGE_TOKEN: 't', SHOPNEX_SECRET: 's' }), 't')
    assert.equal(
      storefrontPurgeToken({ SHOPNEX_SECRET: 's' }),
      createHash('sha256').update('shopnex-storefront-purge:s').digest('hex'),
    )
    assert.equal(storefrontPurgeToken({}), null)
  })
  test('url: the internal address, else the local port, else the public storefront', () => {
    assert.equal(
      storefrontPurgeUrl({ STOREFRONT_INTERNAL_URL: 'http://sf:9000/x', STOREFRONT_PORT: '4321' }),
      'http://sf:9000/shopnex/cache/purge',
    )
    assert.equal(
      storefrontPurgeUrl({ STOREFRONT_PORT: '4321', STOREFRONT_URL: 'https://a' }),
      'http://127.0.0.1:4321/shopnex/cache/purge',
    )
    assert.equal(
      storefrontPurgeUrl({ STOREFRONT_URL: 'http://localhost:4321' }),
      'http://localhost:4321/shopnex/cache/purge',
    )
    assert.equal(storefrontPurgeUrl({}), null)
  })
})

describe('purgeStorefrontNow', () => {
  test('posts the shop id with the bearer token', async () => {
    assert.equal(await purgeStorefrontNow('shop1', { STOREFRONT_PORT: '4321', STOREFRONT_PURGE_TOKEN: 'tok' }), true)
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.url, 'http://127.0.0.1:4321/shopnex/cache/purge')
    assert.equal(sent[0]!.init.method, 'POST')
    assert.equal((sent[0]!.init.headers as Record<string, string>).authorization, 'Bearer tok')
    assert.deepEqual(JSON.parse(sent[0]!.init.body as string), { shopId: 'shop1' })
  })
  test('does nothing without a token or an address', async () => {
    assert.equal(await purgeStorefrontNow('s', { STOREFRONT_PORT: '4321' }), false)
    assert.equal(await purgeStorefrontNow('s', { SHOPNEX_SECRET: 'x' }), false)
    assert.equal(sent.length, 0)
  })
  test('a storefront that does not answer never fails the caller', async () => {
    setStorefrontPurgeSender(async () => {
      throw new Error('ECONNREFUSED')
    })
    try {
      assert.equal(await purgeStorefrontNow('s', { STOREFRONT_PORT: '1', STOREFRONT_PURGE_TOKEN: 't' }), false)
    } finally {
      setStorefrontPurgeSender(async (url, init) => {
        sent.push({ url, init })
      })
    }
  })
})

describe('purgeStorefront', () => {
  test('many changes to one shop are one purge; another shop gets its own', async () => {
    process.env.STOREFRONT_PORT = '4321'
    process.env.STOREFRONT_PURGE_TOKEN = 'tok'
    purgeStorefront('a')
    purgeStorefront('a')
    purgeStorefront('a')
    purgeStorefront('b')
    await sleep(450)
    assert.deepEqual(sent.map((s) => JSON.parse(s.init.body as string).shopId).sort(), ['a', 'b'])
  })
  test('admin writes purge, reads do not', async () => {
    process.env.STOREFRONT_PORT = '4321'
    process.env.STOREFRONT_PURGE_TOKEN = 'tok'
    afterAdminRoute('r', 'GET')
    afterAdminRoute('r', 'HEAD')
    await sleep(400)
    assert.equal(sent.length, 0)
    afterAdminRoute('w', 'PATCH')
    await sleep(400)
    assert.equal(sent.length, 1)
  })
})
