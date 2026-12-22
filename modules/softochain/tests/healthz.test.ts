// H9: /api/healthz answers 200 while the database works and 503 (no detail) when it does not.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import * as fx from './fixtures'

const { softochainRoutes } = await import('../src/routes')
const { db } = await import('@shopnex/db')

before(fx.prepareDatabase)
after(fx.cleanup)

describe('H9 healthz', () => {
  test('200 {ok:true} when the database answers, no auth needed', async () => {
    const res = await softochainRoutes.request('/healthz')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })
  test('503 {ok:false} and no error detail when the database fails', async () => {
    const original = db.execute
    ;(db as any).execute = () => Promise.reject(new Error('connection refused to secret-host'))
    try {
      const res = await softochainRoutes.request('/healthz')
      assert.equal(res.status, 503)
      const text = await res.text()
      assert.deepEqual(JSON.parse(text), { ok: false })
      assert.ok(!text.includes('secret-host'))
    } finally {
      ;(db as any).execute = original
    }
  })
})
