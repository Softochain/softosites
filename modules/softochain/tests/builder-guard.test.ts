// The chat builder's cost guard: per user, per network, one run at a time.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'

process.env.BETTER_AUTH_SECRET ??= 'test-secret-for-builder-guard-unit-test-32bytes'
const { resetBuilderGuard, takeBuilderRun, takeTranscribeRun } = await import('../src/builder-guard')

const h = (ip?: string) => new Headers(ip ? { 'x-forwarded-for': ip } : {})

describe('builder guard', () => {
  beforeEach(() => {
    resetBuilderGuard()
    delete process.env.BUILDER_RATE_PER_USER
    delete process.env.BUILDER_RATE_PER_IP
    delete process.env.BUILDER_TRANSCRIBE_RATE_PER_USER
    delete process.env.BUILDER_TRANSCRIBE_RATE_PER_IP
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

  test('takeTranscribeRun uses its own bucket, allows one concurrent per user, and enforces user/IP caps', () => {
    process.env.BUILDER_TRANSCRIBE_RATE_PER_USER = '2'
    process.env.BUILDER_TRANSCRIBE_RATE_PER_IP = '2'
    const chat = takeBuilderRun('u-voice', h('2.2.2.2'))
    assert.ok(chat.ok, 'chat run does not block transcription')
    const t1 = takeTranscribeRun('u-voice', h('2.2.2.2'))
    assert.ok(t1.ok)
    const busy = takeTranscribeRun('u-voice', h('2.2.2.2'))
    assert.ok(!busy.ok && busy.reason === 'busy')
    if (t1.ok) t1.release()
    const t2 = takeTranscribeRun('u-voice', h('2.2.2.2'))
    assert.ok(t2.ok)
    if (t2.ok) t2.release()
    const userOver = takeTranscribeRun('u-voice', h('3.3.3.3'))
    assert.ok(!userOver.ok && userOver.reason === 'user')
    const ipOver = takeTranscribeRun('u-other', h('2.2.2.2'))
    assert.ok(!ipOver.ok && ipOver.reason === 'ip')
    assert.ok(takeTranscribeRun('u-chain', new Headers({ 'x-forwarded-for': '2.2.2.2, 4.4.4.4' })).ok)
    if (chat.ok) chat.release()
  })
})
