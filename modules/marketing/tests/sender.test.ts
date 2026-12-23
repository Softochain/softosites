// Sending to the platforms with a mocked fetch: request shape, secrets kept out of errors, what is retried.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marketingConfigSchema } from '../src/config'
import type { TrackedEvent } from '../src/events'
import { buildRequest, scrub, sendEvent, type FetchLike } from '../src/sender'
import type { Credentials } from '../src/settings'

const META_TOKEN = 'EAAdemoTOKENnotreal123'
const GA_SECRET = 'demoGaSecret456'
const TT_TOKEN = 'ttDemoToken789'

const creds = (over: Partial<Credentials> = {}): Credentials => ({
  config: marketingConfigSchema.parse({
    ga4: { enabled: true, measurementId: 'G-ABC1234', serverSide: true },
    meta: { enabled: true, pixelId: '1234567890', serverSide: true, testEventCode: 'TEST123' },
    tiktok: { enabled: true, pixelId: 'CABCDEFGHIJ1234567', serverSide: true, testEventCode: 'TEST456' },
  }),
  metaAccessToken: META_TOKEN,
  ga4ApiSecret: GA_SECRET,
  tiktokAccessToken: TT_TOKEN,
  ...over,
})

const event: TrackedEvent = { name: 'Purchase', eventId: 'order_o1', time: 1_766_000_000, value: 10, currency: 'BDT', orderId: 'o1', user: {} }

type Call = { url: string; headers: Record<string, string>; body: string }
function mock(...responses: { status: number; body?: string }[] | [Error]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  let i = 0
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body })
    const r = responses[Math.min(i++, responses.length - 1)]!
    if (r instanceof Error) throw r
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body ?? '' }
  }
  return { fetch, calls }
}

test('Meta: graph URL, token in the body, test code only on a test send', async () => {
  const { fetch, calls } = mock({ status: 200, body: '{"events_received":1}' })
  const res = await sendEvent('meta', event, creds(), { fetch, test: true })
  assert.equal(res.ok, true)
  assert.match(calls[0]!.url, /^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/1234567890\/events$/)
  const body = JSON.parse(calls[0]!.body)
  assert.equal(body.access_token, META_TOKEN)
  assert.equal(body.test_event_code, 'TEST123')
  assert.equal(body.data[0].event_id, 'order_o1')
  const live = buildRequest('meta', event, creds())
  assert.ok(!('skip' in live) && !('test_event_code' in (live.body as object)))
})

test('TikTok: token in the access-token header, code != 0 is a failure', async () => {
  const { fetch, calls } = mock({ status: 200, body: '{"code":40002,"message":"bad pixel"}' })
  const res = await sendEvent('tiktok', event, creds(), { fetch })
  assert.equal(calls[0]!.headers['access-token'], TT_TOKEN)
  assert.equal(calls[0]!.url, 'https://business-api.tiktok.com/open_api/v1.3/event/track/')
  assert.equal(res.ok, false)
  assert.equal(res.retry, false)
  const busy = await sendEvent('tiktok', event, creds(), { fetch: mock({ status: 200, body: '{"code":50001}' }).fetch })
  assert.equal(busy.retry, true)
})

test('GA4: debug endpoint on a test send, validation messages reported', async () => {
  const { fetch, calls } = mock({ status: 200, body: '{"validationMessages":[{"description":"bad param"}]}' })
  const res = await sendEvent('ga4', event, creds(), { fetch, test: true })
  assert.match(calls[0]!.url, /^https:\/\/www\.google-analytics\.com\/debug\/mp\/collect\?measurement_id=G-ABC1234&api_secret=/)
  assert.equal(res.ok, false)
  assert.ok(!res.error!.includes(GA_SECRET))
  const live = buildRequest('ga4', event, creds())
  assert.ok(!('skip' in live) && live.url.includes('/mp/collect?'))
})

test('5xx, 429 and network errors are retried; 4xx is not; secrets never appear in errors', async () => {
  const r500 = await sendEvent('meta', event, creds(), { fetch: mock({ status: 500, body: `oops access_token=${META_TOKEN}` }).fetch })
  assert.deepEqual([r500.ok, r500.status, r500.retry], [false, 500, true])
  assert.ok(!r500.error!.includes(META_TOKEN))
  const r429 = await sendEvent('meta', event, creds(), { fetch: mock({ status: 429 }).fetch })
  assert.equal(r429.retry, true)
  const r400 = await sendEvent('meta', event, creds(), { fetch: mock({ status: 400, body: `{"error":{"message":"Invalid token ${META_TOKEN}"}}` }).fetch })
  assert.deepEqual([r400.ok, r400.retry], [false, false])
  assert.ok(!r400.error!.includes(META_TOKEN))
  const net = await sendEvent('ga4', event, creds(), { fetch: mock(new Error(`connect failed https://x/?api_secret=${GA_SECRET}`)).fetch })
  assert.deepEqual([net.ok, net.status, net.retry], [false, null, true])
  assert.ok(!net.error!.includes(GA_SECRET))
})

test('nothing is sent when a platform is off or has no token', async () => {
  const { fetch, calls } = mock({ status: 200 })
  const res = await sendEvent('meta', event, creds({ metaAccessToken: null }), { fetch })
  assert.deepEqual([res.ok, res.retry, res.error], [false, false, 'No Meta access token'])
  const off = creds()
  off.config.tiktok.serverSide = false
  assert.ok('skip' in buildRequest('tiktok', event, off))
  assert.equal(calls.length, 0)
})

test('scrub removes every token and query secret', () => {
  const out = scrub(`a ${META_TOKEN} b ${TT_TOKEN} c ${GA_SECRET} api_secret=zzz access-token=yyy`, creds())
  for (const s of [META_TOKEN, TT_TOKEN, GA_SECRET, 'zzz', 'yyy']) assert.ok(!out.includes(s), s)
})
