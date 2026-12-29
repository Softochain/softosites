// Unit tests for the hosted WordPress AI Builder API (POST /api/builder/plan) and wp-token-cli.ts.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { PlatformAi } = await import('@shopnex/ai')
const { DEFAULT_TIMING } = await import('../../ai/src/platform/pool')
const { softochainRoutes } = await import('../src/routes')
const {
  WP_BUILDER_DEFAULT_DAILY_CAP,
  WP_BUILDER_GEMINI_MODEL,
  WP_BUILDER_GROQ_MODEL,
  WP_BUILDER_IP_PER_MINUTE,
  WP_BUILDER_MAX_BODY_BYTES,
  WP_BUILDER_MAX_PROMPT_CHARS,
  WP_BUILDER_MAX_SYSTEM_CHARS,
  deriveWpBuilderKey,
  extractPlanObject,
  mintWpBuilderToken,
  resetWpBuilderLimits,
  setWpBuilderAi,
  takeWpTokenDailySlot,
  verifyWpBuilderToken,
} = await import('../src/wp-builder')

const execFileAsync = promisify(execFile)
const CLI_PATH = fileURLToPath(new URL('../src/wp-token-cli.ts', import.meta.url))
const APP_HOST = 'app.example.test'
const SITE_HOST = 'wp-test.softochain.com'
const SITE_URL = `https://${SITE_HOST}`
const GEMINI_KEY = 'AIza-secret-gemini-key-should-never-leak'
const GROQ_KEY = 'gsk-secret-groq-key-should-never-leak'
const WP_SECRET = 'dedicated-wp-builder-secret-0123456789abcdef'

const futureExp = (seconds = 3600) => Math.floor(Date.now() / 1000) + seconds

const geminiOk = (text: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 24 },
      modelVersion: WP_BUILDER_GEMINI_MODEL,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

const groqOk = (text: string) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 15, completion_tokens: 30 },
      model: WP_BUILDER_GROQ_MODEL,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

function makeAi(
  handler: (url: string, init: RequestInit) => Promise<Response>,
  opts: { gemini?: string[]; groq?: string[]; disabled?: boolean } = {},
) {
  return new PlatformAi(
    {
      keys: { gemini: opts.gemini ?? [GEMINI_KEY], groq: opts.groq ?? [GROQ_KEY] },
      models: { gemini: WP_BUILDER_GEMINI_MODEL, groq: WP_BUILDER_GROQ_MODEL },
      disabled: opts.disabled ?? false,
      dailyRequestCap: null,
      dailyTokenCap: null,
      monthlyTokenCap: null,
      timing: DEFAULT_TIMING,
    },
    handler,
  )
}

function validBody(over: Record<string, unknown> = {}) {
  return {
    system: 'Return a JSON WordPress site plan.',
    prompt: 'Build a coffee shop website in Dhaka.',
    site: SITE_URL,
    ...over,
  }
}

async function postPlan(opts: {
  url?: string
  host?: string
  forwardedHost?: string
  token?: string | null
  body?: unknown
  rawBody?: BodyInit | null
  contentType?: string | null
  headers?: Record<string, string>
} = {}) {
  const headers = new Headers(opts.headers)
  if (opts.host) headers.set('host', opts.host)
  if (opts.forwardedHost) headers.set('x-forwarded-host', opts.forwardedHost)
  if (opts.token !== null) headers.set('authorization', `Bearer ${opts.token ?? mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() })}`)
  if (opts.contentType !== null) headers.set('content-type', opts.contentType ?? 'application/json')
  const payload = opts.rawBody !== undefined ? opts.rawBody : JSON.stringify(opts.body ?? validBody())
  const req = new Request(opts.url ?? `https://${APP_HOST}/builder/plan`, {
    method: 'POST',
    headers,
    body: payload,
    ...(payload instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit)
  const res = await softochainRoutes.request(req)
  const text = await res.text()
  let json: Record<string, unknown> | null = null
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

beforeEach(() => {
  resetWpBuilderLimits()
  process.env.APP_URL = `https://${APP_HOST}`
  process.env.SOFTOCHAIN_SHARED_SECRET = fx.SECRET
  delete process.env.ADMIN_HOST
  delete process.env.SOFTOCHAIN_SHARED_SECRET_NEXT
  delete process.env.SOFTOCHAIN_WP_BUILDER_SECRET
  delete process.env.CLIENT_IP_HEADER
  setWpBuilderAi(makeAi(async () => geminiOk(JSON.stringify({ siteName: 'Roast BD', pages: ['home'] }))))
})

afterEach(() => {
  resetWpBuilderLimits()
  setWpBuilderAi(null)
  process.env.APP_URL = `https://${APP_HOST}`
  process.env.SOFTOCHAIN_SHARED_SECRET = fx.SECRET
  delete process.env.ADMIN_HOST
  delete process.env.SOFTOCHAIN_SHARED_SECRET_NEXT
  delete process.env.SOFTOCHAIN_WP_BUILDER_SECRET
  delete process.env.CLIENT_IP_HEADER
})

describe('wp-builder host isolation', () => {
  test('returns 404 on shop subdomains, previews, custom domains, and mismatched host headers', async () => {
    const token = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() })
    const cases = [
      { url: 'https://shop.sites.example.test/builder/plan', host: 'shop.sites.example.test' },
      { url: 'https://p1042.sites.example.test/builder/plan', host: 'p1042.sites.example.test' },
      { url: 'https://custom-customer.example/builder/plan', host: 'custom-customer.example' },
      { url: `https://${APP_HOST}/builder/plan`, host: APP_HOST, forwardedHost: 'shop.sites.example.test' },
      { url: `https://${APP_HOST}/builder/plan`, host: 'evil.example', forwardedHost: APP_HOST },
      { url: `https://${APP_HOST}/builder/plan`, forwardedHost: `${APP_HOST}, evil.example` },
    ]
    for (const c of cases) {
      const r = await postPlan({ ...c, token })
      assert.equal(r.status, 404, `expected 404 for ${JSON.stringify(c)}`)
      assert.deepEqual(r.json, { error: 'Not found' })
    }
    const otherRes = await softochainRoutes.request('https://shop.sites.example.test/builder/other')
    assert.equal(otherRes.status, 404)
    const appOther = await softochainRoutes.request(`https://${APP_HOST}/builder/other`)
    assert.equal(appOther.status, 404)
  })

  test('respects ADMIN_HOST override when set', async () => {
    process.env.ADMIN_HOST = 'aisitebuilder.softochain.com'
    assert.equal((await postPlan({ url: `https://${APP_HOST}/builder/plan` })).status, 404)
    const ok = await postPlan({ url: 'https://aisitebuilder.softochain.com/builder/plan' })
    assert.equal(ok.status, 200)
  })
})

describe('wp-builder token verification & secret management', () => {
  test('rejects missing, malformed, tampered, expired, wrong-secret, uppercase-site, and wildcard tokens with 401', async () => {
    const valid = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() })
    const [, bodyPart, sigPart] = /^scwp_([^.]+)\.([^.]+)$/.exec(valid)!
    const wrongSecret = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() }, 'other-secret-0123456789abcdef0123')
    const expired = mintWpBuilderToken({ site: SITE_HOST, exp: Math.floor(Date.now() / 1000) - 5 })
    const tamperedSig = `scwp_${bodyPart}.${sigPart.slice(0, -1)}${sigPart.endsWith('A') ? 'B' : 'A'}`
    const tamperedBody = `scwp_${Buffer.from(JSON.stringify({ site: 'evil.com', exp: futureExp() })).toString('base64url')}.${sigPart}`
    const key = deriveWpBuilderKey(fx.SECRET!)
    const upperBody = Buffer.from(JSON.stringify({ site: 'WP-TEST.SOFTOCHAIN.COM', exp: futureExp() })).toString('base64url')
    const upperToken = `scwp_${upperBody}.${createHmac('sha256', key).update(upperBody).digest('base64url')}`
    const wildBody = Buffer.from(JSON.stringify({ site: '*.softochain.com', exp: futureExp() })).toString('base64url')
    const wildToken = `scwp_${wildBody}.${createHmac('sha256', key).update(wildBody).digest('base64url')}`

    for (const token of [null, '', 'not-a-token', 'scwp_onlyonepart', 'scwp_a.b.c', wrongSecret, expired, tamperedSig, tamperedBody, upperToken, wildToken]) {
      const r = await postPlan({ token })
      assert.equal(r.status, 401, `expected 401 for token=${String(token)}`)
      assert.equal(r.headers.get('cache-control'), 'no-store')
    }
  })

  test('uses SOFTOCHAIN_WP_BUILDER_SECRET exclusively when set and supports shared secret rotation when unset', async () => {
    const nextSecret = 'next-shared-secret-0123456789abcdef'
    process.env.SOFTOCHAIN_SHARED_SECRET_NEXT = nextSecret
    const rotated = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() }, nextSecret)
    assert.equal((await postPlan({ token: rotated })).status, 200)

    process.env.SOFTOCHAIN_WP_BUILDER_SECRET = WP_SECRET
    const fromShared = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() }, fx.SECRET)
    const fromDedicated = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() }, WP_SECRET)
    assert.equal((await postPlan({ token: fromShared })).status, 401)
    assert.equal((await postPlan({ token: fromDedicated })).status, 200)
  })

  test('returns 503 when no signing secret is configured', async () => {
    delete process.env.SOFTOCHAIN_SHARED_SECRET
    delete process.env.SOFTOCHAIN_SHARED_SECRET_NEXT
    delete process.env.SOFTOCHAIN_WP_BUILDER_SECRET
    const r = await postPlan({ token: 'scwp_dummy.dummy' })
    assert.equal(r.status, 503)
  })

  test('uses dedicated HKDF domain separation (cannot verify with raw or SSO key)', () => {
    const body = Buffer.from(JSON.stringify({ site: SITE_HOST, exp: futureExp() })).toString('base64url')
    const rawSigned = `scwp_${body}.${createHmac('sha256', fx.SECRET!).update(body).digest('base64url')}`
    assert.equal(verifyWpBuilderToken(rawSigned), null)
    const valid = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), dailyCap: 9999, plan: 'pro' })
    const parsed = verifyWpBuilderToken(valid)
    assert.ok(parsed)
    assert.equal(parsed.dailyCap, 500)
    assert.equal(parsed.plan, 'pro')
  })
})

describe('wp-builder validation & body limits', () => {
  test('returns 413 for body > 32KB (with Content-Length and streamed without Content-Length)', async () => {
    const oversize = JSON.stringify(validBody({ system: 'a'.repeat(WP_BUILDER_MAX_BODY_BYTES + 100) }))
    const withCl = await postPlan({ rawBody: oversize, headers: { 'content-length': String(Buffer.byteLength(oversize)) } })
    assert.equal(withCl.status, 413)

    const bytes = new TextEncoder().encode(oversize)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 20_000))
        controller.enqueue(bytes.subarray(20_000))
        controller.close()
      },
    })
    const streamed = await postPlan({ rawBody: stream })
    assert.equal(streamed.status, 413)
  })

  test('returns 400 for bad content-type, invalid JSON/UTF-8, invalid fields, invalid URL, and site host mismatch', async () => {
    assert.equal((await postPlan({ contentType: 'text/plain' })).status, 400)
    assert.equal((await postPlan({ rawBody: '{not json' })).status, 400)
    assert.equal((await postPlan({ rawBody: new Uint8Array([0xff, 0xfe, 0xfd]) })).status, 400)
    assert.equal((await postPlan({ body: [] })).status, 400)
    assert.equal((await postPlan({ body: validBody({ system: '' }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ system: 's'.repeat(WP_BUILDER_MAX_SYSTEM_CHARS + 1) }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ prompt: '   ' }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ prompt: 'p'.repeat(WP_BUILDER_MAX_PROMPT_CHARS + 1) }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ site: 'not-a-url' }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ site: `ftp://${SITE_HOST}` }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ site: `https://user:pass@${SITE_HOST}` }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ site: 'https://other.example.com' }) })).status, 400)
    assert.equal((await postPlan({ body: validBody({ site: `https://sub.${SITE_HOST}` }) })).status, 400)

    // Uppercase host with subpath in home_url() matches exact lowercase token site
    const upper = await postPlan({ body: validBody({ site: `https://${SITE_HOST.toUpperCase()}/blog` }) })
    assert.equal(upper.status, 200)
  })
})

describe('wp-builder rate limits', () => {
  test('enforces per-token daily cap (custom & default) and resets on next UTC day', async () => {
    const token = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), dailyCap: 2 })
    assert.equal((await postPlan({ token })).status, 200)
    assert.equal((await postPlan({ token })).status, 200)
    const blocked = await postPlan({ token })
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)

    // Different token has its own independent daily cap
    const other = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), dailyCap: 1 })
    assert.equal((await postPlan({ token: other })).status, 200)

    // Default daily cap is 20 and resets cleanly at next UTC midnight
    const day1 = Date.UTC(2026, 11, 29, 23, 59, 0)
    const day2 = Date.UTC(2026, 11, 30, 0, 0, 1)
    for (let i = 0; i < WP_BUILDER_DEFAULT_DAILY_CAP; i++) {
      assert.equal(takeWpTokenDailySlot('hash-default', WP_BUILDER_DEFAULT_DAILY_CAP, day1).ok, true)
    }
    assert.equal(takeWpTokenDailySlot('hash-default', WP_BUILDER_DEFAULT_DAILY_CAP, day1).ok, false)
    assert.equal(takeWpTokenDailySlot('hash-default', WP_BUILDER_DEFAULT_DAILY_CAP, day2).ok, true)
  })

  test('enforces 20/min per-IP cap via CLIENT_IP_HEADER and ignores comma-chained headers', async () => {
    process.env.CLIENT_IP_HEADER = 'x-real-ip'
    for (let i = 0; i < WP_BUILDER_IP_PER_MINUTE; i++) {
      const token = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), dailyCap: 100, plan: `req-${i}` })
      const r = await postPlan({ token, headers: { 'x-real-ip': '203.0.113.55' } })
      assert.equal(r.status, 200)
    }
    const over = await postPlan({
      token: mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), plan: 'over' }),
      headers: { 'x-real-ip': '203.0.113.55' },
    })
    assert.equal(over.status, 429)
    assert.ok(Number(over.headers.get('retry-after')) >= 1)

    // Comma-chained header is not trusted as a spoofable IP bucket
    const chained = await postPlan({
      token: mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), plan: 'chain' }),
      headers: { 'x-real-ip': '203.0.113.55, 198.51.100.1' },
    })
    assert.equal(chained.status, 200)
  })
})

describe('wp-builder upstream AI, fallback, JSON extraction & safe errors', () => {
  test('calls Gemini gemini-3-flash-preview with thinkingLevel minimal and responseMimeType application/json', async () => {
    let seenUrl = ''
    let seenBody: Record<string, unknown> = {}
    setWpBuilderAi(
      makeAi(async (url, init) => {
        seenUrl = url
        seenBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return geminiOk(JSON.stringify({ siteName: 'Roast BD', sections: [{ type: 'hero' }] }))
      }),
    )
    const r = await postPlan()
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.deepEqual(r.json, { plan: { siteName: 'Roast BD', sections: [{ type: 'hero' }] } })
    assert.match(seenUrl, /gemini-3-flash-preview:generateContent/)
    const genCfg = seenBody.generationConfig as Record<string, unknown>
    assert.equal(genCfg.responseMimeType, 'application/json')
    assert.deepEqual(genCfg.thinkingConfig, { thinkingLevel: 'minimal' })
  })

  test('falls back to Groq openai/gpt-oss-120b when Gemini returns 429', async () => {
    const calls: string[] = []
    let groqPayload: Record<string, unknown> = {}
    setWpBuilderAi(
      makeAi(async (url, init) => {
        calls.push(url)
        if (url.includes('generativelanguage.googleapis.com')) {
          return new Response(`rate limit hit secret=${GEMINI_KEY}`, { status: 429 })
        }
        groqPayload = JSON.parse(String(init.body)) as Record<string, unknown>
        return groqOk(JSON.stringify({ siteName: 'Fallback Bakery', pages: ['home', 'menu'] }))
      }),
    )
    const r = await postPlan()
    assert.equal(r.status, 200)
    assert.equal(calls.length, 2)
    assert.match(calls[0]!, /generativelanguage\.googleapis\.com/)
    assert.match(calls[1]!, /api\.groq\.com/)
    assert.equal(groqPayload.model, WP_BUILDER_GROQ_MODEL)
    assert.deepEqual(groqPayload.response_format, { type: 'json_object' })
    assert.deepEqual(r.json, { plan: { siteName: 'Fallback Bakery', pages: ['home', 'menu'] } })
  })

  test('extracts markdown-fenced JSON objects and rejects arrays/primitives/garbage with 502', async () => {
    assert.deepEqual(extractPlanObject('```json\n{"siteName":"Fenced"}\n```'), { siteName: 'Fenced' })
    assert.deepEqual(extractPlanObject('Here is your plan:\n```\n{"a":1}\n```\nEnjoy.'), { a: 1 })
    assert.equal(extractPlanObject('[1,2,3]'), null)
    assert.equal(extractPlanObject('"hello"'), null)
    assert.equal(extractPlanObject('not json at all'), null)

    setWpBuilderAi(makeAi(async () => geminiOk('```json\n{"siteName":"Roast"}\n```')))
    assert.deepEqual((await postPlan()).json, { plan: { siteName: 'Roast' } })

    setWpBuilderAi(makeAi(async () => geminiOk('Sorry, cannot help with that.')))
    assert.equal((await postPlan()).status, 502)

    setWpBuilderAi(makeAi(async () => geminiOk('["not","an","object"]')))
    assert.equal((await postPlan()).status, 502)
  })

  test('returns 503 when AI is missing or disabled without consuming daily cap', async () => {
    const token = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp(), dailyCap: 1 })
    setWpBuilderAi(makeAi(async () => geminiOk('{}'), { gemini: [], groq: [] }))
    assert.equal((await postPlan({ token })).status, 503)

    setWpBuilderAi(makeAi(async () => geminiOk('{}'), { disabled: true }))
    assert.equal((await postPlan({ token })).status, 503)

    // Quota was NOT burned by 503 responses
    setWpBuilderAi(makeAi(async () => geminiOk('{"ok":true}')))
    assert.equal((await postPlan({ token })).status, 200)
    assert.equal((await postPlan({ token })).status, 429)
  })

  test('never leaks secrets, tokens, prompts, or raw upstream bodies in error responses', async () => {
    const promptSecret = 'ULTRA_PRIVATE_USER_PROMPT_9911'
    const token = mintWpBuilderToken({ site: SITE_HOST, exp: futureExp() })
    setWpBuilderAi(
      makeAi(async () => new Response(`bad upstream key=${GEMINI_KEY} groq=${GROQ_KEY} prompt=${promptSecret}`, { status: 400 })),
    )
    const r = await postPlan({ token, body: validBody({ prompt: promptSecret }) })
    assert.equal(r.status, 502)
    for (const sensitive of [GEMINI_KEY, GROQ_KEY, fx.SECRET!, token, promptSecret, 'bad upstream']) {
      assert.equal(r.text.includes(sensitive), false, `response leaked ${sensitive}`)
    }
  })
})

describe('wp-token-cli.ts', () => {
  test('mints a verifiable token via node with --secret-stdin and rejects bad flags without leaking secrets', async () => {
    const child = execFileAsync(process.execPath, [CLI_PATH, '--site', SITE_HOST, '--days', '30', '--cap', '15', '--plan', 'starter', '--secret-stdin'])
    child.child.stdin?.end(`${WP_SECRET}\n`)
    const { stdout, stderr } = await child
    assert.equal(stderr, '')
    const token = stdout.trim()
    assert.ok(token.startsWith('scwp_'))
    assert.equal(token.includes(WP_SECRET), false)
    const verified = verifyWpBuilderToken(token, { secrets: [WP_SECRET] })
    assert.ok(verified)
    assert.equal(verified.site, SITE_HOST)
    assert.equal(verified.dailyCap, 15)
    assert.equal(verified.plan, 'starter')
    const deltaDays = (verified.exp - Math.floor(Date.now() / 1000)) / 86_400
    assert.ok(deltaDays > 29.9 && deltaDays <= 30.1)

    await assert.rejects(
      execFileAsync(process.execPath, [CLI_PATH, '--site', `https://${SITE_HOST}`], { env: { ...process.env, SOFTOCHAIN_WP_BUILDER_SECRET: WP_SECRET } }),
      (err: unknown) => {
        const stderrText = String((err as { stderr?: string }).stderr ?? '')
        return stderrText.includes('--site') && !stderrText.includes(WP_SECRET)
      },
    )
  })
})
