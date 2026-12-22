// H3: a request that died mid-flight must not block its retries, "still running" is retryable, and attaching a domain
// the shop already has is a repeat, not a conflict.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { softochainRoutes } = await import('../src/routes')
const { sign } = await import('../src/signing')
const { softochainIdempotency } = await import('../src/softochain.schema')
const { attachDomain } = await import('../src/domains')
const { IDEMPOTENCY_LEASE_SECONDS } = await import('../src/config')
const { shopDomains } = await import('@shopnex/tenancy/schema')
const { eq } = await import('drizzle-orm')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 92000
async function call(method: string, path: string, body: unknown, key: string) {
  const raw = JSON.stringify(body)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonce = randomBytes(16).toString('hex')
  const signature = sign(fx.SECRET!, { timestamp, nonce, method, path: `/softochain${path}`, body: raw })
  const res = await softochainRoutes.request(`/softochain${path}`, {
    method,
    headers: { 'x-sc-timestamp': timestamp, 'x-sc-nonce': nonce, 'x-sc-signature': signature, 'content-type': 'application/json', 'idempotency-key': key },
    body: raw,
  })
  return { status: res.status, json: (await res.json()) as any, headers: res.headers }
}
const hashOf = (method: string, path: string, body: unknown) =>
  createHash('sha256').update(`${method}\n/softochain${path}\n${JSON.stringify(body)}`).digest('hex')
const createBody = () => ({ project_no: ++project, kind: 'store', name: 'Rong Bazar' })
const k = (p: string) => `${p}-${randomBytes(6).toString('hex')}`
async function activeShop() {
  const id = (await call('POST', '/shops', createBody(), k('c'))).json.shop_id
  const a = await call('POST', `/shops/${id}/activate`, { plan: 'business', order_id: 3 }, k('a'))
  assert.equal(a.status, 200, JSON.stringify(a.json))
  return id as string
}

describe('H3 idempotency claims', () => {
  test('a claim left by a crashed request is released after the lease and the retry runs', async () => {
    const body = createBody()
    const key = `crashed-${randomBytes(6).toString('hex')}`
    await fx.db.insert(softochainIdempotency).values({
      key,
      requestHash: hashOf('POST', '/shops', body),
      status: 0,
      body: '',
      createdAt: new Date(Date.now() - (IDEMPOTENCY_LEASE_SECONDS + 5) * 1000),
    })
    const r = await call('POST', '/shops', body, key)
    assert.equal(r.status, 201, JSON.stringify(r.json))
    const again = await call('POST', '/shops', body, key)
    assert.equal(again.status, 201)
    assert.equal(again.headers.get('idempotent-replay'), 'true')
    assert.equal(again.json.shop_id, r.json.shop_id)
  })

  test('a request still running answers 503 with Retry-After, not a final 409', async () => {
    const body = createBody()
    const key = `running-${randomBytes(6).toString('hex')}`
    await fx.db.insert(softochainIdempotency).values({ key, requestHash: hashOf('POST', '/shops', body), status: 0, body: '' })
    const r = await call('POST', '/shops', body, key)
    assert.equal(r.status, 503)
    assert.equal(r.json.error.code, 'unavailable')
    assert.equal(r.headers.get('retry-after'), '5')
  })
})

describe('H3 domains', () => {
  test('attaching a domain the shop already has returns its records instead of a conflict', async () => {
    const id = await activeShop()
    const first = await attachDomain(id, 'rongbazar-h3.example.com')
    const second = await attachDomain(id, 'RongBazar-H3.example.com')
    assert.equal(second.domain, first.domain)
    assert.equal(second.status, 'pending')
    assert.deepEqual(second.records, first.records)
  })

  test('activation with a domain retried under a new key still succeeds', async () => {
    const id = (await call('POST', '/shops', createBody(), `c-${randomBytes(6).toString('hex')}`)).json.shop_id
    const body = { plan: 'business', order_id: 7, custom_domain: 'rongbazar-h3b.example.com' }
    const a = await call('POST', `/shops/${id}/activate`, body, `a-${randomBytes(6).toString('hex')}`)
    assert.equal(a.status, 200, JSON.stringify(a.json))
    const b = await call('POST', `/shops/${id}/activate`, body, `a-${randomBytes(6).toString('hex')}`)
    assert.equal(b.status, 200, JSON.stringify(b.json))
    assert.equal(b.json.status, 'active')
  })

  test('a verified domain on another shop is still a conflict', async () => {
    const one = await activeShop()
    const two = await activeShop()
    await attachDomain(one, 'rongbazar-h3c.example.com')
    await fx.db.update(shopDomains).set({ verifiedAt: new Date() }).where(eq(shopDomains.domain, 'rongbazar-h3c.example.com'))
    await assert.rejects(() => attachDomain(two, 'rongbazar-h3c.example.com'), (e: any) => e.code === 'CONFLICT')
  })
})
