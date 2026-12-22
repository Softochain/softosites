// The parts with no database: UA parsing and bot filter, client IP behind the proxy, IP masking, source
// classification, payload validation, the rate limiter and the tracker itself.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { isBot, parseUa } from '../src/ua'
import { classifySource, clientIp, isPrivateIp, maskIp, parseBody } from '../src/request'
import { RateLimiter } from '../src/rate-limit'
import { TRACKER_BYTES, TRACKER_JS } from '../src/tracker'

const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36',
  fbInApp: 'Mozilla/5.0 (Linux; Android 12; RMX3263 Build/SP1A.210812.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.193 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/447.0.0.32.106;]',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  iphoneInstagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 309.0.2.28.108 (iPhone14,5; iOS 17_1; en_US; en; scale=3.00; 1170x2532; 540904747)',
  tiktok: 'Mozilla/5.0 (Linux; Android 11; V2027 Build/RP1A.200720.012; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.6045.193 Mobile Safari/537.36 trill_310503 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/31.5.3 ByteLocale/en BytedanceWebview/d8a21c6',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
  winFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
  samsungTab: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Safari/537.36',
  opera: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 OPR/79.0.4195.76505',
}

describe('user agent', () => {
  test('device, os and browser', () => {
    assert.deepEqual(parseUa(UA.androidChrome), { device: 'mobile', os: 'Android', browser: 'Chrome' })
    assert.deepEqual(parseUa(UA.fbInApp), { device: 'mobile', os: 'Android', browser: 'Facebook' })
    assert.deepEqual(parseUa(UA.iphoneSafari), { device: 'mobile', os: 'iOS', browser: 'Safari' })
    assert.deepEqual(parseUa(UA.iphoneInstagram), { device: 'mobile', os: 'iOS', browser: 'Instagram' })
    assert.deepEqual(parseUa(UA.tiktok), { device: 'mobile', os: 'Android', browser: 'TikTok' })
    assert.deepEqual(parseUa(UA.macSafari), { device: 'desktop', os: 'macOS', browser: 'Safari' })
    assert.deepEqual(parseUa(UA.winEdge), { device: 'desktop', os: 'Windows', browser: 'Edge' })
    assert.deepEqual(parseUa(UA.winFirefox), { device: 'desktop', os: 'Windows', browser: 'Firefox' })
    assert.deepEqual(parseUa(UA.samsungTab), { device: 'tablet', os: 'Android', browser: 'Samsung Internet' })
    assert.equal(parseUa(UA.opera).browser, 'Opera')
  })
  test('an iPad asking for the desktop site is a tablet when the tracker saw a touch screen', () => {
    assert.deepEqual(parseUa(UA.macSafari, true), { device: 'tablet', os: 'iPadOS', browser: 'Safari' })
  })
  test('bots are recognised; real browsers are not', () => {
    const bots = [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
      'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
      'curl/8.4.0 something long enough',
      'python-requests/2.31.0 and some more',
      'WhatsApp/2.23.20.0 A',
      '',
      'short',
    ]
    for (const b of bots) assert.equal(isBot(b), true, b)
    for (const u of Object.values(UA)) assert.equal(isBot(u), false, u)
  })
})

describe('client ip behind the proxy', () => {
  const h = (xff?: string, real?: string) => new Headers({ ...(xff && { 'x-forwarded-for': xff }), ...(real && { 'x-real-ip': real }) })
  test('one trusted hop: the rightmost entry nginx appended, never what the visitor wrote on the left', () => {
    assert.equal(clientIp(h('6.6.6.6, 103.4.145.2'), 1), '103.4.145.2')
    assert.equal(clientIp(h('103.4.145.2'), 1), '103.4.145.2')
    assert.equal(clientIp(h(undefined, '103.4.145.2'), 1), '103.4.145.2')
    assert.equal(clientIp(h('not-an-ip'), 1), null)
  })
  test('two hops (Cloudflare in front of nginx)', () => {
    assert.equal(clientIp(h('6.6.6.6, 103.4.145.2, 172.70.1.1'), 2), '103.4.145.2')
    assert.equal(clientIp(h('172.70.1.1'), 2), null)
  })
  test('no trusted proxy: no address', () => {
    assert.equal(clientIp(h('103.4.145.2'), 0), null)
  })
  test('ipv6 and mapped ipv4', () => {
    assert.equal(clientIp(h('2001:db8::1'), 1), '2001:db8::1')
    assert.equal(clientIp(h('::ffff:103.4.145.2'), 1), '103.4.145.2')
  })
  test('masking and private ranges', () => {
    assert.equal(maskIp('103.4.145.2'), '103.4.145.0')
    assert.equal(maskIp('2001:db8:85a3:1:2:3:4:5'), '2001:db8:85a3::')
    assert.equal(isPrivateIp('192.168.1.4'), true)
    assert.equal(isPrivateIp('100.64.3.3'), true)
    assert.equal(isPrivateIp('103.4.145.2'), false)
    assert.equal(isPrivateIp('::1'), true)
  })
})

describe('source', () => {
  const at = (q: string) => new URL(`https://shop.example.test/p${q}`)
  test('utm tags win and are kept', () => {
    const s = classifySource(at('?utm_source=fb&utm_medium=cpc&utm_campaign=winter_sale&fbclid=IwAR1'), 'https://l.facebook.com/', 'shop.example.test')
    assert.equal(s.source, 'Facebook')
    assert.equal(s.medium, 'cpc')
    assert.equal(s.campaign, 'winter_sale')
    assert.equal(s.clickId, 'fbclid')
  })
  test('ad click ids without utm', () => {
    assert.deepEqual(
      [classifySource(at('?ttclid=x'), null, 'shop.example.test').source, classifySource(at('?gclid=x'), null, 'shop.example.test').medium],
      ['TikTok', 'paid'],
    )
  })
  test('referrers', () => {
    assert.equal(classifySource(at(''), 'https://www.google.com/', 'shop.example.test').source, 'Google')
    assert.equal(classifySource(at(''), 'https://m.facebook.com/', 'shop.example.test').source, 'Facebook')
    assert.equal(classifySource(at(''), 'https://gemini.google.com/app', 'shop.example.test').source, 'Gemini')
    assert.equal(classifySource(at(''), 'https://chatgpt.com/', 'shop.example.test').medium, 'ai')
    const other = classifySource(at(''), 'https://blog.example.org/post', 'shop.example.test')
    assert.deepEqual([other.source, other.medium], ['blog.example.org', 'referral'])
  })
  test('own site and nothing at all are Direct', () => {
    assert.equal(classifySource(at(''), 'https://shop.example.test/other', 'shop.example.test').source, 'Direct')
    assert.equal(classifySource(at(''), null, 'shop.example.test').source, 'Direct')
  })
})

describe('payload validation', () => {
  const good = { k: 'pv', u: 'https://shop.example.test/', v: 'abcdefgh12', s: 'session123', w: '390x844' }
  test('a valid hit parses', () => assert.equal(parseBody(JSON.stringify(good))?.k, 'pv'))
  test('bad ids, sizes, kinds, events and junk are refused', () => {
    for (const bad of [
      { ...good, v: 'x' },
      { ...good, v: '<script>alert(1)</script>' },
      { ...good, w: 'huge' },
      { ...good, k: 'drop' },
      { ...good, e: 'Bad Event!' },
      { ...good, m: -5 },
      { ...good, c: 'not-a-uuid' },
      { ...good, u: 'x'.repeat(2001) },
    ])
      assert.equal(parseBody(JSON.stringify(bad)), null, JSON.stringify(bad).slice(0, 80))
    assert.equal(parseBody('not json'), null)
    assert.equal(parseBody(''), null)
    assert.equal(parseBody(JSON.stringify({ ...good, t: 'x'.repeat(5000) })), null)
  })
})

describe('rate limiter', () => {
  test('a burst, then the refill rate', () => {
    const rl = new RateLimiter(3, 1)
    const t = 1_000_000
    assert.deepEqual([rl.take('a', t), rl.take('a', t), rl.take('a', t), rl.take('a', t)], [true, true, true, false])
    assert.equal(rl.take('b', t), true, 'keys are separate')
    assert.equal(rl.take('a', t + 999), false)
    assert.equal(rl.take('a', t + 1000), true)
  })
})

describe('tracker', () => {
  test('under 2 KB, valid JavaScript, no cookies', () => {
    assert.ok(TRACKER_BYTES < 2048, `tracker is ${TRACKER_BYTES} bytes`)
    assert.ok(gzipSync(TRACKER_JS).length < 1200)
    assert.doesNotThrow(() => new Function(TRACKER_JS.replace('(window,document);', '')))
    assert.ok(!/document\.cookie/.test(TRACKER_JS))
    assert.ok(/sendBeacon/.test(TRACKER_JS))
  })
})
