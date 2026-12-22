// H5: SoftoChain's listener on ai.meter, against the embedded database. The plan's daily AI limit is taken atomically
// before a run (one conditional upsert), given back when the run fails, and the tokens are added after it answers.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const sc = await import('../src')
const { shopLifecycle: life, registerHooks } = sc
const { meterAi } = await import('../src/ai-meter')
const { defineHook } = await import('@shopnex/kit')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

const NOW = new Date('2026-12-22T10:00:00Z')
const DAY = '2026-12-22'
let project = 95000
const preview = () => life.createPreview({ project_no: ++project, kind: 'store', name: 'Meter Shop' }, NOW)
const meter = (shopId: string, phase: 'reserve' | 'settle' | 'release', extra: object = {}) =>
  meterAi(db, { shopId, kind: 'edit', phase, day: DAY, ...extra })
const limitReached = (e: { code?: string }) => e.code === 'LIMIT_REACHED'

describe('ai.meter listener', () => {
  test('is registered on the ai.meter hook that @shopnex/ai runs', () => {
    registerHooks()
    assert.ok(defineHook('ai.meter').listeners.includes('softochain'))
  })

  test('reserve counts edits up to the plan cap, then refuses with LIMIT_REACHED', async () => {
    const v = await preview() // trial: 20 edits a day
    for (let i = 0; i < 20; i++) await meter(v.shop_id, 'reserve')
    await assert.rejects(meter(v.shop_id, 'reserve'), limitReached)
    const u = await life.usage(v.shop_id, 1, NOW)
    assert.equal(u.ai_edits_today, 20, 'a refused reservation does not count')
  })

  test('many reservations at once never pass the cap', async () => {
    const v = await preview()
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => meter(v.shop_id, 'reserve')))
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 20)
    assert.equal((await life.usage(v.shop_id, 1, NOW)).ai_edits_today, 20)
  })

  test('release gives a failed run back, never below zero', async () => {
    const v = await preview()
    await meter(v.shop_id, 'reserve')
    await meter(v.shop_id, 'release')
    await meter(v.shop_id, 'release')
    assert.equal((await life.usage(v.shop_id, 1, NOW)).ai_edits_today, 0)
  })

  test('settle adds the tokens to the day; usage and history report them', async () => {
    const v = await preview()
    await meter(v.shop_id, 'reserve')
    await meter(v.shop_id, 'settle', { usage: { model: 'gemini-test (gemini#1)', inputTokens: 300, outputTokens: 40 } })
    await meter(v.shop_id, 'settle', { usage: { inputTokens: 5, outputTokens: 1 } })
    await meter(v.shop_id, 'settle', { usage: null })
    const u = await life.usage(v.shop_id, 1, NOW)
    assert.equal(u.ai_input_tokens_today, 305)
    assert.equal(u.ai_output_tokens_today, 41)
    assert.deepEqual(u.history[0], { day: DAY, ai_builds: 0, ai_edits: 1, ai_input_tokens: 305, ai_output_tokens: 41 })
  })

  test('builds have their own cap', async () => {
    const v = await preview() // trial: 5 builds a day
    for (let i = 0; i < 5; i++) await meterAi(db, { shopId: v.shop_id, kind: 'build', phase: 'reserve', day: DAY })
    await assert.rejects(meterAi(db, { shopId: v.shop_id, kind: 'build', phase: 'reserve', day: DAY }), limitReached)
    await meter(v.shop_id, 'reserve') // edits still allowed
  })

  test('a shop that is not a SoftoChain shop is neither limited nor recorded', async () => {
    for (let i = 0; i < 50; i++) await meter('default', 'reserve')
    await meter('default', 'settle', { usage: { inputTokens: 10 } })
  })
})
