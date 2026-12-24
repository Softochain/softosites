// SoftoSites AI through generations.run (H5), on the embedded database with the providers mocked: a shop without a key
// of its own gets the platform pool, every run goes through the ai.meter hook (reserve → settle, or reserve → release),
// a refusal from the hook stops the call before any provider is asked, and the key's label (never the key) is kept
// with the generation for cost attribution.
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db, SHOP, aiGenerations } = fx
const { aiService, aiMeter, AI_METER_HOOK, PlatformAi, setPlatformAi, AiError } = await import('../src')
const { aiSettingsService } = await import('../src')
const { DEFAULT_TIMING } = await import('../src/platform/pool')
const { defineHook } = await import('@shopnex/kit')
const { eq } = await import('drizzle-orm')
const { productImages } = await import('@shopnex/catalog/schema')

const KEY = 'g-key-ZZZZ-secret'
let calls = 0
let reply: () => Response
const answer = (text: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 321, candidatesTokenCount: 45 },
      modelVersion: 'gemini-test',
    }),
    { status: 200 },
  )

function usePlatform(keys: string[] = [KEY]) {
  setPlatformAi(
    new PlatformAi(
      {
        keys: { gemini: keys, groq: [] },
        models: { gemini: 'gemini-test', groq: 'groq-test' },
        disabled: false,
        dailyRequestCap: null,
        dailyTokenCap: null,
        monthlyTokenCap: null,
        timing: DEFAULT_TIMING,
      },
      async () => {
        calls++
        return reply()
      },
    ),
  )
}

type Event = { phase: string; kind: string; day: string; usage?: unknown }
const events: Event[] = []
let refuse = false

before(async () => {
  await fx.prepareDatabase()
  aiMeter.on('test', (_conn, p) => {
    events.push({ phase: p.phase, kind: p.kind, day: p.day, usage: p.usage })
    if (refuse && p.phase === 'reserve') throw new Error('LIMIT_REACHED: daily limit used up')
  })
})
beforeEach(async () => {
  await fx.cleanup()
  calls = 0
  events.length = 0
  refuse = false
  reply = () => answer('{"descriptionHtml":"<p>Soft linen.</p>"}')
  usePlatform()
})
afterEach(() => setPlatformAi(null))
after(fx.cleanup)

const describeProduct = async () => {
  const product = await fx.product({ title: 'Linen shirt' })
  return aiService.run(SHOP, { capability: 'product.description', subjectId: product.id, userId: null }, db)
}

describe('SoftoSites AI as built-in AI', () => {
  test('a shop with no key of its own gets SoftoSites AI when the server has keys, and nothing without', async () => {
    assert.equal((await aiSettingsService.active(SHOP, db))?.name, 'SoftoSites AI')
    setPlatformAi(null)
    const saved = process.env.SOFTOSITES_AI_GEMINI_KEYS
    delete process.env.SOFTOSITES_AI_GEMINI_KEYS
    try {
      // From an environment without keys: off, as before
      setPlatformAi(new PlatformAi((await import('../src/platform/gateway')).configFromEnv({})))
      assert.equal(await aiSettingsService.active(SHOP, db), null)
    } finally {
      if (saved !== undefined) process.env.SOFTOSITES_AI_GEMINI_KEYS = saved
    }
  })

  test('runs a capability, checks the answer, and records model + key label with the generation', async () => {
    const result = await describeProduct()
    assert.equal(result.provider.name, 'SoftoSites AI')
    assert.deepEqual(result.output, { descriptionHtml: '<p>Soft linen.</p>' })
    assert.deepEqual(result.usage, { model: 'gemini-test (gemini#1)', inputTokens: 321, outputTokens: 45 })
    const [row] = await db.select().from(aiGenerations).where(eq(aiGenerations.id, result.id))
    assert.equal(row?.status, 'succeeded')
    assert.ok(!JSON.stringify(row).includes(KEY), 'the key is never stored')
  })

  test('a model that wraps its JSON in a code fence still works', async () => {
    reply = () => answer('```json\n{"descriptionHtml":"<p>Fenced.</p>"}\n```')
    assert.deepEqual((await describeProduct()).output, { descriptionHtml: '<p>Fenced.</p>' })
  })

  test('retries once on truncated/bad JSON, logs safe metadata, and succeeds when retry returns valid JSON', async () => {
    const logs: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => logs.push(args.map(String).join(' '))
    try {
      reply = () =>
        calls === 1
          ? new Response(
              JSON.stringify({
                candidates: [{ content: { parts: [{ text: '{"descriptionHtml":"<p>cut' }] }, finishReason: 'MAX_TOKENS' }],
                usageMetadata: { promptTokenCount: 111, candidatesTokenCount: 222 },
                modelVersion: 'gemini-test',
              }),
              { status: 200 },
            )
          : answer('{"descriptionHtml":"<p>Recovered.</p>"}')
      const result = await describeProduct()
      assert.equal(calls, 2)
      assert.deepEqual(result.output, { descriptionHtml: '<p>Recovered.</p>' })
      assert.equal(logs.length, 1)
      assert.match(logs[0]!, /gemini-test/)
      assert.match(logs[0]!, /gemini#1/)
      assert.match(logs[0]!, /MAX_TOKENS/)
      assert.match(logs[0]!, /"outputTokens":222/)
      assert.ok(!logs[0]!.includes(KEY), 'never logs the API key')
      assert.ok(!logs[0]!.includes('Linen shirt'), 'never logs the prompt')
    } finally {
      console.warn = origWarn
    }
  })

  test('fails with PROVIDER_FAILED when both attempts return invalid JSON', async () => {
    const origWarn = console.warn
    console.warn = () => {}
    try {
      reply = () => answer('not json {')
      await assert.rejects(describeProduct(), (e: unknown) => {
        assert.ok(e instanceof AiError && e.code === 'PROVIDER_FAILED')
        assert.match(e.message, /cut off or incomplete/)
        return true
      })
      assert.equal(calls, 2)
    } finally {
      console.warn = origWarn
    }
  })

  test('image alt text is refused (the platform models do not see images), without calling anyone', async () => {
    const product = await fx.product({ title: 'Mug' })
    await db.insert(productImages).values({ productId: product.id, url: 'https://img.example/mug.jpg', position: 0 })
    await assert.rejects(
      aiService.run(SHOP, { capability: 'product.image_alt', subjectId: product.id, userId: null }, db),
      (e: unknown) => e instanceof AiError,
    )
    assert.equal(calls, 0)
  })

  test('all keys failing: PROVIDER_FAILED with a message for staff, never the key', async () => {
    reply = () => new Response(`no ${KEY}`, { status: 503 })
    await assert.rejects(describeProduct(), (e: unknown) => {
      assert.ok(e instanceof AiError && e.code === 'PROVIDER_FAILED')
      assert.match(e.message, /busy/)
      assert.ok(!e.message.includes(KEY))
      return true
    })
  })
})

describe('the ai.meter hook around every run', () => {
  test('is the hook other modules listen to by name', () => {
    assert.equal(AI_METER_HOOK, 'ai.meter')
    assert.ok(defineHook('ai.meter').listeners.includes('test'))
  })

  test('success: reserve as an edit before the call, settle with the tokens after', async () => {
    await describeProduct()
    assert.deepEqual(
      events.map((e) => e.phase),
      ['reserve', 'settle'],
    )
    assert.equal(events[0]!.kind, 'edit')
    assert.equal(events[0]!.day, events[1]!.day)
    assert.deepEqual(events[1]!.usage, { model: 'gemini-test (gemini#1)', inputTokens: 321, outputTokens: 45 })
  })

  test('a failed call releases its reservation', async () => {
    reply = () => new Response('down', { status: 503 })
    await assert.rejects(describeProduct())
    assert.deepEqual(
      events.map((e) => e.phase),
      ['reserve', 'release'],
    )
  })

  test('a refused reservation stops the run before any provider is called, and nothing is saved', async () => {
    refuse = true
    await assert.rejects(describeProduct(), /LIMIT_REACHED/)
    assert.equal(calls, 0)
    assert.equal(await db.$count(aiGenerations, eq(aiGenerations.shopId, SHOP)), 0)
  })

  test('a build is metered as a build', async () => {
    const product = await fx.product({ title: 'Linen shirt' })
    await aiService.run(SHOP, { capability: 'product.description', subjectId: product.id, userId: null, kind: 'build' }, db)
    assert.equal(events[0]!.kind, 'build')
  })

  test('runs through an installed app are metered too', async () => {
    await fx.startFakeApp()
    try {
      setPlatformAi(null)
      setPlatformAi(new PlatformAi((await import('../src/platform/gateway')).configFromEnv({})))
      await fx.aiApp({ name: 'Writer', capabilities: ['product.description'] })
      fx.answers({ descriptionHtml: '<p>From the app.</p>' }, { model: 'm-1', inputTokens: 7, outputTokens: 3 })
      await describeProduct()
      assert.deepEqual(
        events.map((e) => e.phase),
        ['reserve', 'settle'],
      )
      assert.deepEqual(events[1]!.usage, { model: 'm-1', inputTokens: 7, outputTokens: 3 })
    } finally {
      await fx.stopFakeApp()
    }
  })
})
