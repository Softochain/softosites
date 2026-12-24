// The chat builder's cost guard: per user, per network, one run at a time.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'

process.env.BETTER_AUTH_SECRET ??= 'test-secret-for-builder-guard-unit-test-32bytes'
const { resetBuilderGuard, takeBuilderRun } = await import('../src/builder-guard')

const h = (ip?: string) => new Headers(ip ? { 'x-forwarded-for': ip } : {})

describe('builder guard', () => {
  beforeEach(() => {
    resetBuilderGuard()
    delete process.env.BUILDER_RATE_PER_USER
    delete process.env.BUILDER_RATE_PER_IP
  })

  test('one run at a time per user, free again after release', () => {
    const a = takeBuilderRun('u1', h('1.1.1.1'))
    assert.ok(a.ok)
    const b = takeBuilderRun('u1', h('1.1.1.1'))
    assert.ok(!b.ok && b.reason === 'busy')
    if (a.ok) a.release()
    assert.ok(takeBuilderRun('u1', h('1.1.1.1')).ok)
  })

  test('per-user cap per 10 minutes, then it frees up', () => {
    process.env.BUILDER_RATE_PER_USER = '3'
    const t0 = 1_000_000
    for (let i = 0; i < 3; i++) {
      const r = takeBuilderRun('u2', h(), t0 + i)
      assert.ok(r.ok)
      if (r.ok) r.release()
    }
    const over = takeBuilderRun('u2', h(), t0 + 10)
    assert.ok(!over.ok && over.reason === 'user' && over.retryAfterS > 0)
    assert.ok(takeBuilderRun('u2', h(), t0 + 10 * 60_000 + 5).ok)
  })

  test('per-address cap holds across different users; a chained header is ignored', () => {
    process.env.BUILDER_RATE_PER_IP = '2'
    for (const u of ['a', 'b']) {
      const r = takeBuilderRun(u, h('9.9.9.9'))
      assert.ok(r.ok)
      if (r.ok) r.release()
    }
    const over = takeBuilderRun('c', h('9.9.9.9'))
    assert.ok(!over.ok && over.reason === 'ip')
    assert.ok(takeBuilderRun('d', new Headers({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8' })).ok)
  })
})
