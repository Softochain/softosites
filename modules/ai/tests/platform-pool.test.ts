// SoftoSites AI (H5): the key pool and the gateway, with the providers mocked. No real provider is called and no
// database is needed: round-robin, cool-down on 429 and spent quota, the 5xx circuit breaker, Gemini → Groq failover,
// the global budget and kill switch, per-key counters, and that a key never shows up in anything we produce.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PlatformAi, PlatformAiError, configFromEnv, type PlatformConfig } from '../src/platform/gateway'
import { DEFAULT_TIMING, KeyPool, parseKeys } from '../src/platform/pool'
import { classify } from '../src/platform/clients'

const G = ['g-key-AAAA-secret', 'g-key-BBBB-secret', 'g-key-CCCC-secret']
const Q = ['q-key-DDDD-secret', 'q-key-EEEE-secret']
const ALL_KEYS = [...G, ...Q]

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | 'network'
interface Call {
  provider: 'gemini' | 'groq'
  key: string
  url: string
  body: Record<string, unknown>
}

/** A fake fetch: answers per key from a script (default: success), records every call */
function fakeProviders(script: (call: Call, n: number) => Reply | undefined = () => undefined) {
  const calls: Call[] = []
  const fetchFn = async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    const provider = url.includes('googleapis') ? 'gemini' : 'groq'
    const key = provider === 'gemini' ? headers['x-goog-api-key']! : headers.authorization!.replace('Bearer ', '')
    const call: Call = { provider, key, url, body: JSON.parse(String(init.body)) as Record<string, unknown> }
    calls.push(call)
    const reply = script(call, calls.length) ?? { status: 200 }
    if (reply === 'network') throw new TypeError('fetch failed')
    const ok =
      provider === 'gemini'
        ? {
            candidates: [{ content: { parts: [{ text: '{"descriptionHtml":"<p>ok</p>"}' }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
            modelVersion: 'gemini-test',
          }
        : {
            choices: [{ message: { content: '{"descriptionHtml":"<p>ok</p>"}' } }],
            usage: { prompt_tokens: 50, completion_tokens: 10 },
            model: 'groq-test',
          }
    const body = reply.body ?? (reply.status === 200 ? ok : { error: { message: 'fail' } })
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: reply.status,
      headers: reply.headers,
    })
  }
  return { calls, fetchFn }
}

function setup(
  script?: Parameters<typeof fakeProviders>[0],
  config: Partial<PlatformConfig> = {},
  keys: { gemini?: string[]; groq?: string[] } = {},
) {
  let now = Date.parse('2026-12-22T10:00:00Z')
  const fake = fakeProviders(script)
  const ai = new PlatformAi(
    {
      keys: { gemini: keys.gemini ?? G, groq: keys.groq ?? Q },
      models: { gemini: 'gemini-test', groq: 'groq-test' },
      disabled: false,
      dailyRequestCap: null,
      dailyTokenCap: null,
      monthlyTokenCap: null,
      timing: DEFAULT_TIMING,
      ...config,
    },
    fake.fetchFn,
    () => now,
  )
  return { ai, calls: fake.calls, advance: (ms: number) => (now += ms) }
}

const REQ = { system: 'sys', text: 'write', maxTokens: 300, json: true }
const noKeyIn = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const k of ALL_KEYS) assert.ok(!text.includes(k), `a key leaked into: ${text.slice(0, 120)}`)
}
const reject = async (p: Promise<unknown>, code: string) => {
  let caught: unknown
  try {
    await p
  } catch (e) {
    caught = e
  }
  assert.ok(caught instanceof PlatformAiError, `expected PlatformAiError ${code}`)
  assert.equal(caught.code, code)
  noKeyIn(caught.message)
  noKeyIn(caught.attempts)
  return caught
}

describe('config from the environment', () => {
  test('comma or newline separated keys, blanks and duplicates dropped; defaults for the rest', () => {
    assert.deepEqual(parseKeys(' a, b ,,a\nc '), ['a', 'b', 'c'])
    assert.deepEqual(parseKeys(undefined), [])
    const c = configFromEnv({
      SOFTOSITES_AI_GEMINI_KEYS: 'k1,k2',
      SOFTOSITES_AI_GROQ_KEYS: 'k3',
      SOFTOSITES_AI_DAILY_REQUEST_CAP: '500',
      SOFTOSITES_AI_COOLDOWN_SECONDS: '30',
      SOFTOSITES_AI_DISABLED: 'true',
    })
    assert.deepEqual(c.keys, { gemini: ['k1', 'k2'], groq: ['k3'] })
    assert.equal(c.dailyRequestCap, 500)
    assert.equal(c.dailyTokenCap, null)
    assert.equal(c.timing.rateLimitMs, 30_000)
    assert.equal(c.disabled, true)
    assert.equal(c.models.gemini, 'gemini-2.5-flash')
    assert.equal(configFromEnv({}).disabled, false)
  })

  test('HTTP failures are classified for the pool', () => {
    assert.equal(classify(429, 'Too many requests'), 'rate_limited')
    assert.equal(classify(429, '{"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded for requests per day"}'), 'quota_exhausted')
    assert.equal(classify(429, 'Rate limit reached for model on tokens per day (TPD)'), 'quota_exhausted')
    assert.equal(classify(401, ''), 'auth')
    assert.equal(classify(403, ''), 'auth')
    assert.equal(classify(503, ''), 'server_error')
    assert.equal(classify(400, 'bad'), null)
    // Gemini's bad-key answers are 400s
    assert.equal(classify(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'), 'auth')
    assert.equal(classify(400, '{"error":{"code":400,"status":"PERMISSION_DENIED"}}'), 'auth')
    assert.equal(classify(400, '{"error":{"code":400,"message":"Invalid JSON payload","status":"INVALID_ARGUMENT"}}'), null)
  })
})

describe('round-robin and per-key counters', () => {
  test('spreads calls over the Gemini keys in turn and counts requests and tokens per key', async () => {
    const { ai, calls } = setup()
    for (let i = 0; i < 6; i++) await ai.complete(REQ)
    assert.deepEqual(
      calls.map((c) => c.key),
      [G[0], G[1], G[2], G[0], G[1], G[2]],
    )
    const health = ai.usage().keys.filter((k) => k.provider === 'gemini')
    assert.deepEqual(
      health.map((k) => [k.label, k.requests, k.successes, k.inputTokens, k.outputTokens]),
      [
        ['gemini#1', 2, 2, 200, 40],
        ['gemini#2', 2, 2, 200, 40],
        ['gemini#3', 2, 2, 200, 40],
      ],
    )
    assert.equal(ai.usage().requests, 6)
    assert.equal(ai.usage().tokens, 6 * 120)
    noKeyIn(ai.usage())
  })

  test('the key goes in a header, never in the URL, and JSON is asked for', async () => {
    const { ai, calls } = setup()
    const r = await ai.complete(REQ)
    assert.equal(r.provider, 'gemini')
    assert.equal(r.keyLabel, 'gemini#1')
    assert.equal(r.text, '{"descriptionHtml":"<p>ok</p>"}')
    noKeyIn(calls[0]!.url)
    assert.match(calls[0]!.url, /models\/gemini-test:generateContent$/)
    assert.deepEqual((calls[0]!.body.generationConfig as Record<string, unknown>).responseMimeType, 'application/json')
  })

  test('gemini returns finishReason, sets thinkingConfig by model in json mode only, and retries without thinkingConfig on HTTP 400', async () => {
    const { gemini, groq } = await import('../src/platform/clients')
    const seen: Record<string, unknown>[] = []
    const okGemini = (finishReason = 'STOP') =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
          modelVersion: 'gemini-3-flash-preview',
        }),
        { status: 200 },
      )
    const mockFetch = async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return okGemini('MAX_TOKENS')
    }

    // gemini-3-* in json mode
    const r3 = await gemini(mockFetch, 'k', 'gemini-3-flash-preview', { system: 's', text: 't', maxTokens: 16384, json: true })
    assert.equal(r3.finishReason, 'MAX_TOKENS')
    assert.deepEqual((seen.at(-1)!.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingLevel: 'minimal' })
    assert.equal((seen.at(-1)!.generationConfig as Record<string, unknown>).maxOutputTokens, 16384)

    // gemini-2.5-* in json mode
    await gemini(mockFetch, 'k', 'gemini-2.5-flash', { system: 's', text: 't', maxTokens: 4096, json: true })
    assert.deepEqual((seen.at(-1)!.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingBudget: 0 })

    // json: false -> no thinkingConfig
    await gemini(mockFetch, 'k', 'gemini-3-flash-preview', { system: 's', text: 't', maxTokens: 4096, json: false })
    assert.equal((seen.at(-1)!.generationConfig as Record<string, unknown>).thinkingConfig, undefined)

    // HTTP 400 mentioning thinking -> retries once without thinkingConfig
    const retryBodies: Record<string, unknown>[] = []
    const rRetry = await gemini(
      async (_url, init) => {
        retryBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        if (retryBodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'thinkingConfig is not supported by this model' } }), { status: 400 })
        }
        return okGemini('STOP')
      },
      'k',
      'gemini-3-flash-preview',
      { system: 's', text: 't', maxTokens: 16384, json: true },
    )
    assert.equal(retryBodies.length, 2)
    assert.ok((retryBodies[0]!.generationConfig as Record<string, unknown>).thinkingConfig)
    assert.equal((retryBodies[1]!.generationConfig as Record<string, unknown>).thinkingConfig, undefined)
    assert.equal(rRetry.finishReason, 'STOP')

    // groq returns finishReason and caps max_tokens at 8192
    let groqBody: Record<string, unknown> = {}
    const rg = await groq(
      async (_url, init) => {
        groqBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
            model: 'llama-3.3-70b-versatile',
          }),
          { status: 200 },
        )
      },
      'k',
      'llama-3.3-70b-versatile',
      { system: 's', text: 't', maxTokens: 16384, json: true },
    )
    assert.equal(rg.finishReason, 'length')
    assert.equal(groqBody.max_tokens, 8192)
  })
})

describe('cool-down, circuit breaker and failover', () => {
  test('a 429 puts the key on cool-down and the same call goes on with the next key; it comes back afterwards', async () => {
    const { ai, calls, advance } = setup((c) => (c.key === G[0] ? { status: 429, body: 'slow down' } : undefined))
    const r = await ai.complete(REQ)
    assert.equal(r.keyLabel, 'gemini#2')
    assert.deepEqual(
      calls.map((c) => c.key),
      [G[0], G[1]],
    )
    const k1 = ai.usage().keys.find((k) => k.label === 'gemini#1')!
    assert.equal(k1.available, false)
    assert.equal(k1.lastFailure, 'rate_limited')

    // While it cools down it is skipped
    calls.length = 0
    await ai.complete(REQ)
    await ai.complete(REQ)
    assert.ok(!calls.some((c) => c.key === G[0]), 'a cooling key is not used')

    advance(DEFAULT_TIMING.rateLimitMs + 1)
    assert.equal(ai.usage().keys.find((k) => k.label === 'gemini#1')!.available, true)
  })

  test("Retry-After is honoured, and a spent daily quota cools the key for much longer", async () => {
    const { ai, advance } = setup((c) =>
      c.key === G[0]
        ? { status: 429, body: 'slow', headers: { 'retry-after': '5' } }
        : c.key === G[1]
          ? { status: 429, body: 'RESOURCE_EXHAUSTED: quota exceeded per day' }
          : undefined,
    )
    await ai.complete(REQ)
    advance(6_000)
    const health = Object.fromEntries(ai.usage().keys.map((k) => [k.label, k]))
    assert.equal(health['gemini#1']!.available, true, 'back after its Retry-After')
    assert.equal(health['gemini#2']!.available, false, 'quota cool-down is longer')
    assert.equal(health['gemini#2']!.lastFailure, 'quota_exhausted')
    advance(DEFAULT_TIMING.quotaMs)
    assert.equal(ai.usage().keys.find((k) => k.label === 'gemini#2')!.available, true)
  })

  test('repeated 5xx opens the circuit of that key only after the threshold', async () => {
    const pool = new KeyPool({ gemini: ['a', 'b'] }, DEFAULT_TIMING, () => 0)
    for (let i = 0; i < DEFAULT_TIMING.breakerThreshold - 1; i++) {
      const lease = pool.next('gemini', new Set(['gemini#2']))!
      pool.failed(lease, 'server_error')
      assert.equal(pool.health()[0]!.available, true, 'still closed below the threshold')
    }
    pool.failed(pool.next('gemini', new Set(['gemini#2']))!, 'server_error')
    assert.equal(pool.health()[0]!.available, false, 'open at the threshold')
    assert.equal(pool.next('gemini')!.label, 'gemini#2')
    // a success resets the count
    const b = pool.next('gemini')!
    pool.failed(b, 'server_error')
    pool.succeeded(b)
    pool.failed(b, 'server_error')
    pool.failed(b, 'server_error')
    assert.equal(pool.health()[1]!.available, true)
  })

  test('a refused key (401) is set aside; a network error counts like a 5xx', async () => {
    const { ai } = setup((c) => (c.key === G[0] ? { status: 401 } : c.key === G[1] ? 'network' : undefined))
    const r = await ai.complete(REQ)
    assert.equal(r.keyLabel, 'gemini#3')
    const h = Object.fromEntries(ai.usage().keys.map((k) => [k.label, k]))
    assert.equal(h['gemini#1']!.lastFailure, 'auth')
    assert.equal(h['gemini#1']!.available, false)
    assert.equal(h['gemini#2']!.lastFailure, 'server_error')
    assert.equal(h['gemini#2']!.available, true, 'one network error does not open the circuit')
  })

  test('a Gemini key refused with 400 API_KEY_INVALID is rested for 24h and the next Gemini key answers (not Groq)', async () => {
    const bad = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }
    const { ai, calls, advance } = setup((c) => (c.key === G[0] ? { status: 400, body: bad } : undefined))
    const r = await ai.complete(REQ)
    assert.equal(r.provider, 'gemini')
    assert.equal(r.keyLabel, 'gemini#2')
    const h = Object.fromEntries(ai.usage().keys.map((k) => [k.label, k]))
    assert.equal(h['gemini#1']!.lastFailure, 'auth')
    assert.equal(h['gemini#1']!.available, false)
    // still rested just under a day later, back after it
    advance(DEFAULT_TIMING.authMs - 60_000)
    for (let i = 0; i < 4; i++) await ai.complete(REQ)
    assert.equal(calls.filter((c) => c.key === G[0]).length, 1)
    advance(120_000)
    assert.equal(ai.usage().keys.find((k) => k.label === 'gemini#1')!.available, true)
  })

  test('when every Gemini key fails, Groq answers', async () => {
    const { ai, calls } = setup((c) => (c.provider === 'gemini' ? { status: 503 } : undefined))
    const r = await ai.complete(REQ)
    assert.equal(r.provider, 'groq')
    assert.equal(r.keyLabel, 'groq#1')
    assert.equal(r.model, 'groq-test')
    assert.deepEqual(r.inputTokens, 50)
    assert.deepEqual(
      calls.map((c) => c.key),
      [...G, Q[0]],
    )
    assert.deepEqual((calls.at(-1)!.body.response_format as Record<string, unknown>).type, 'json_object')
  })

  test('only Groq keys configured: Groq is used directly', async () => {
    const { ai, calls } = setup(undefined, {}, { gemini: [] })
    assert.equal((await ai.complete(REQ)).provider, 'groq')
    assert.equal(calls.length, 1)
  })

  test('a bad request (400) is not retried on other Gemini keys and does not cool the key; Groq is tried', async () => {
    const { ai, calls } = setup((c) => (c.provider === 'gemini' ? { status: 400, body: 'invalid' } : undefined))
    const r = await ai.complete(REQ)
    assert.equal(r.provider, 'groq')
    assert.equal(calls.filter((c) => c.provider === 'gemini').length, 1)
    assert.ok(ai.usage().keys.every((k) => k.available))
  })

  test('nothing answers: a clear UNAVAILABLE error naming the keys tried by label, never the keys', async () => {
    const { ai } = setup(() => ({ status: 503, body: `upstream said ${G[0]}` }))
    const e = await reject(ai.complete(REQ), 'UNAVAILABLE')
    assert.deepEqual(
      e.attempts.map((a) => a.label),
      ['gemini#1', 'gemini#2', 'gemini#3', 'groq#1', 'groq#2'],
    )
    assert.match(e.message, /busy/)
  })

  test('every provider rejects the request itself: REJECTED', async () => {
    const { ai } = setup(() => ({ status: 400, body: 'bad' }))
    await reject(ai.complete(REQ), 'REJECTED')
  })

  test('all keys cooling: UNAVAILABLE without calling anyone', async () => {
    const { ai, calls } = setup(() => ({ status: 429, body: 'slow' }))
    await reject(ai.complete(REQ), 'UNAVAILABLE')
    calls.length = 0
    await reject(ai.complete(REQ), 'UNAVAILABLE')
    assert.equal(calls.length, 0)
  })
})

describe('global budget and kill switch', () => {
  test('the kill switch refuses before any call', async () => {
    const { ai, calls } = setup(undefined, { disabled: true })
    await reject(ai.complete(REQ), 'DISABLED')
    assert.equal(calls.length, 0)
    assert.equal(ai.configured, false)
  })

  test('no keys: NOT_CONFIGURED', async () => {
    const { ai } = setup(undefined, {}, { gemini: [], groq: [] })
    assert.equal(ai.configured, false)
    await reject(ai.complete(REQ), 'NOT_CONFIGURED')
  })

  test('the daily request cap stops calls for the rest of the day, and resets the next day', async () => {
    const { ai, calls, advance } = setup(undefined, { dailyRequestCap: 2 })
    await ai.complete(REQ)
    await ai.complete(REQ)
    await reject(ai.complete(REQ), 'BUDGET_EXHAUSTED')
    assert.equal(calls.length, 2)
    advance(24 * 60 * 60_000)
    await ai.complete(REQ)
    assert.equal(calls.length, 3)
  })

  test('the daily and monthly token caps', async () => {
    const daily = setup(undefined, { dailyTokenCap: 200 })
    await daily.ai.complete(REQ) // 120
    await daily.ai.complete(REQ) // 240
    await reject(daily.ai.complete(REQ), 'BUDGET_EXHAUSTED')

    const monthly = setup(undefined, { monthlyTokenCap: 120 })
    await monthly.ai.complete(REQ)
    monthly.advance(24 * 60 * 60_000) // a new day does not reset the month
    await reject(monthly.ai.complete(REQ), 'BUDGET_EXHAUSTED')
  })
})
