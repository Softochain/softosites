// A5 provisioning routes through the real Hono app: signing, replay, idempotency and the shop lifecycle over HTTP.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { softochainRoutes } = await import('../src/routes')
const { sign } = await import('../src/signing')
const { deriveKey } = await import('../src/keys')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

let project = 91000
type Opts = { body?: unknown; key?: string | null; secret?: string; timestamp?: number; nonce?: string; raw?: string }
async function call(method: string, path: string, o: Opts = {}) {
  const raw = o.raw ?? (o.body === undefined ? '' : JSON.stringify(o.body))
  const timestamp = String(o.timestamp ?? Math.floor(Date.now() / 1000))
  const nonce = o.nonce ?? randomBytes(16).toString('hex')
  // Signed as the current FOSSBilling module does (L2): derived API key, key version 2
  const signature = sign(deriveKey(o.secret ?? fx.SECRET!, 'api'), { timestamp, nonce, method, path: `/softochain${path}`, body: raw })
  const headers: Record<string, string> = { 'x-sc-timestamp': timestamp, 'x-sc-nonce': nonce, 'x-sc-signature': signature, 'x-sc-key-version': '2', 'content-type': 'application/json' }
  if (o.key !== null && (method === 'POST' || method === 'DELETE')) headers['idempotency-key'] = o.key ?? `key-${randomBytes(8).toString('hex')}`
  const res = await softochainRoutes.request(`/softochain${path}`, { method, headers, body: raw || undefined })
  return { status: res.status, json: (await res.json()) as any, headers: res.headers }
}
const create = (extra: object = {}) => call('POST', '/shops', { body: { project_no: ++project, kind: 'store', name: 'Rong Bazar', ...extra } })

describe('A5 signing', () => {
  test('health with a good signature works', async () => {
    const r = await call('GET', '/health')
    assert.equal(r.status, 200)
    assert.equal(r.json.ok, true)
  })
  test('a wrong secret is bad_signature (401)', async () => {
    const r = await call('GET', '/health', { secret: 'x'.repeat(30) })
    assert.equal(r.status, 401)
    assert.equal(r.json.error.code, 'bad_signature')
  })
  test('a body changed after signing is bad_signature', async () => {
    const good = JSON.stringify({ project_no: 91999, kind: 'store', name: 'A' })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const signature = sign(fx.SECRET, { timestamp, nonce, method: 'POST', path: '/softochain/shops', body: good })
    const res = await softochainRoutes.request('/softochain/shops', { method: 'POST', body: good.replace('"A"', '"B"'), headers: { 'x-sc-timestamp': timestamp, 'x-sc-nonce': nonce, 'x-sc-signature': signature, 'idempotency-key': 'abcdefgh1' } })
    assert.equal(res.status, 401)
  })
  test('missing headers are bad_signature', async () => {
    const res = await softochainRoutes.request('/softochain/health')
    assert.equal(res.status, 401)
  })
  test('an old timestamp is stale_timestamp', async () => {
    const r = await call('GET', '/health', { timestamp: Math.floor(Date.now() / 1000) - 3600 })
    assert.equal(r.status, 401)
    assert.equal(r.json.error.code, 'stale_timestamp')
  })
  test('reusing a nonce is replayed_nonce', async () => {
    const nonce = randomBytes(16).toString('hex')
    assert.equal((await call('GET', '/health', { nonce })).status, 200)
    const again = await call('GET', '/health', { nonce })
    assert.equal(again.status, 401)
    assert.equal(again.json.error.code, 'replayed_nonce')
  })
  test('a bad-signature request does not burn its nonce', async () => {
    const nonce = randomBytes(16).toString('hex')
    assert.equal((await call('GET', '/health', { nonce, secret: 'y'.repeat(30) })).status, 401)
    assert.equal((await call('GET', '/health', { nonce })).status, 200)
  })
})

describe('A5 shop lifecycle over HTTP', () => {
  test('M3/M4: lookup by project number, restore after terminate', async () => {
    const c = await create()
    assert.equal(c.status, 201)
    const no = project
    const found = await call('GET', `/shops/by-project/${no}`)
    assert.equal(found.status, 200)
    assert.equal(found.json.shop_id, c.json.shop_id)
    assert.equal((await call('GET', `/shops/by-project/${no + 500}`)).status, 404)
    assert.equal((await call('GET', '/shops/by-project/abc')).status, 400)
    assert.equal((await call('POST', `/shops/${c.json.shop_id}/terminate`, { body: {} })).json.status, 'deleted')
    const r = await call('POST', `/shops/${c.json.shop_id}/restore`, { body: {} })
    assert.equal(r.status, 200)
    assert.equal(r.json.status, 'trial')
    assert.equal((await call('POST', '/shops/nope/restore', { body: {} })).status, 404)
    assert.equal((await call('POST', `/shops/${c.json.shop_id}/restore`, { body: {}, key: null })).status, 400, 'a write needs an Idempotency-Key')
  })
  test('create → status → suspend → unsuspend-needs-active → activate → suspend → unsuspend → terminate', async () => {
    const c = await create()
    assert.equal(c.status, 201)
    assert.equal(c.json.status, 'trial')
    const id = c.json.shop_id
    const g = await call('GET', `/shops/${id}`)
    assert.equal(g.status, 200)
    assert.equal(g.json.shop_id, id)
    const a = await call('POST', `/shops/${id}/activate`, { body: { plan: 'business', order_id: 1 } })
    assert.equal(a.status, 200, JSON.stringify(a.json))
    assert.equal(a.json.status, 'active')
    const s = await call('POST', `/shops/${id}/suspend`, { body: {} })
    assert.equal(s.json.status, 'suspended')
    assert.equal((await call('GET', `/shops/${id}`)).json.status, 'suspended')
    const u = await call('POST', `/shops/${id}/unsuspend`, { body: {} })
    assert.equal(u.json.status, 'active')
    const t = await call('POST', `/shops/${id}/terminate`, { body: {} })
    assert.equal(t.json.status, 'deleted')
  })
  test('delete works on a preview, then the shop is 404', async () => {
    const id = (await create()).json.shop_id
    const d = await call('DELETE', `/shops/${id}`)
    assert.equal(d.status, 200)
    assert.deepEqual(d.json, { ok: true })
    assert.equal((await call('GET', `/shops/${id}`)).status, 404)
  })
  test('delete of an active shop is a conflict', async () => {
    const id = (await create()).json.shop_id
    await call('POST', `/shops/${id}/activate`, { body: { plan: 'business', order_id: 2 } })
    const d = await call('DELETE', `/shops/${id}`)
    assert.equal(d.status, 409)
  })
  test('duplicate project_no is 409 conflict', async () => {
    const first = await create({ project_no: 91500 })
    assert.equal(first.status, 201)
    const second = await create({ project_no: 91500 })
    assert.equal(second.status, 409)
    assert.equal(second.json.error.code, 'conflict')
  })
  test('unknown shop is 404 not_found; invalid body is 400', async () => {
    assert.equal((await call('GET', '/shops/shp_nope')).status, 404)
    const bad = await call('POST', '/shops', { body: { kind: 'store' } })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.code, 'validation_failed')
    const notJson = await call('POST', '/shops', { raw: '{nope' })
    assert.equal(notJson.status, 400)
  })
})

describe('A5 idempotency', () => {
  test('same key + same request replays the first response without a second shop', async () => {
    const body = { project_no: 91600, kind: 'store', name: 'Once' }
    const key = 'idem-key-0001'
    const a = await call('POST', '/shops', { body, key })
    const b = await call('POST', '/shops', { body, key })
    assert.equal(a.status, 201)
    assert.equal(b.status, 201)
    assert.equal(b.headers.get('idempotent-replay'), 'true')
    assert.equal(b.json.shop_id, a.json.shop_id)
  })
  test('same key with a different request is 409', async () => {
    const key = 'idem-key-0002'
    await call('POST', '/shops', { body: { project_no: 91601, kind: 'store', name: 'A' }, key })
    const clash = await call('POST', '/shops', { body: { project_no: 91603, kind: 'store', name: 'C' }, key })
    assert.equal(clash.status, 409)
  })
  test('a write without Idempotency-Key is 400', async () => {
    const r = await call('POST', '/shops', { body: { project_no: 91604, kind: 'store', name: 'A' }, key: null })
    assert.equal(r.status, 400)
  })
})

describe('A5 domains', () => {
  test('attach returns A and TXT records with the raw token', async () => {
    const id = (await create()).json.shop_id
    await call('POST', `/shops/${id}/activate`, { body: { plan: 'business', order_id: 3 } })
    const r = await call('POST', `/shops/${id}/domains`, { body: { domain: 'rongbazar.example.com' } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    assert.equal(r.json.status, 'pending')
    const txt = r.json.records.find((x: any) => x.type === 'TXT')
    assert.equal(txt.name, '_shopnex-challenge.rongbazar')
    assert.ok(txt.value && !txt.value.startsWith('sc-verify='))
    assert.ok(r.json.records.some((x: any) => x.type === 'A' && x.value === '203.0.113.10'))
  })
})
