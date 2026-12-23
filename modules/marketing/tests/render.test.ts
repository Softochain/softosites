// Snippets, verification tags, consent gating, escaping and the page config the storefront receives.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marketingConfigSchema, normalizeVerification, validateJsonLd } from '../src/config'
import { escapeHtml, gateByConsent, pathMatches, renderPage, renderSnippets, scriptJson, seoTargetsFor, verificationTags } from '../src/render'

const snippet = (over: Partial<Parameters<typeof renderSnippets>[0][number]>) => ({
  id: over.name ?? 'x',
  name: 'x',
  location: 'head' as const,
  code: '<meta name="x">',
  enabled: true,
  position: 0,
  pages: [] as string[],
  consent: 'none' as const,
  ...over,
})

test('escapeHtml and scriptJson neutralise markup', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  const json = scriptJson({ v: '</script><script>alert(1)</script>', s: 'a\u2028b', c: '<!--' })
  assert.ok(!json.includes('</script>'))
  assert.ok(!json.includes('<!--'))
  assert.ok(!json.includes('\u2028'))
  assert.deepEqual(JSON.parse(json), { v: '</script><script>alert(1)</script>', s: 'a\u2028b', c: '<!--' })
})

test('pathMatches: exact, wildcard, home and trailing slashes', () => {
  assert.equal(pathMatches([], '/anything'), true)
  assert.equal(pathMatches(['/'], '/'), true)
  assert.equal(pathMatches(['/'], '/products/a'), false)
  assert.equal(pathMatches(['/products/*'], '/products/shirt'), true)
  assert.equal(pathMatches(['/products/*'], '/collections/all'), false)
  assert.equal(pathMatches(['/pages/about/'], '/pages/about?x=1'), true)
  assert.equal(pathMatches(['/a.b'], '/aXb'), false, 'dots are literal')
})

test('renderSnippets keeps load order, drops disabled and off-page snippets, and escapes names', () => {
  const out = renderSnippets(
    [
      snippet({ name: 'second', code: '<script>two()</script>', position: 2 }),
      snippet({ name: 'first', code: '<script>one()</script>', position: 1 }),
      snippet({ name: 'off', code: '<script>off()</script>', enabled: false }),
      snippet({ name: 'only-products', code: '<script>p()</script>', pages: ['/products/*'] }),
      snippet({ name: 'end --> <b>', location: 'body_end', code: '<script>end()</script>' }),
      snippet({ name: 'start', location: 'body_start', code: '<noscript>s</noscript>' }),
    ],
    '/',
  )
  assert.ok(out.head.indexOf('one()') < out.head.indexOf('two()'), 'position orders snippets')
  assert.ok(!out.head.includes('off()'))
  assert.ok(!out.head.includes('p()'))
  assert.ok(out.body_end.includes('end()'))
  assert.ok(!out.body_end.includes('--> <b>'), 'a name cannot close the comment')
  assert.ok(out.body_start.includes('<noscript>s</noscript>'))
  assert.ok(renderSnippets([snippet({ name: 'p', code: 'P', pages: ['/products/*'] })], '/products/x').head.includes('P'))
})

test('gateByConsent turns scripts and iframes into consent placeholders', () => {
  assert.equal(gateByConsent('<script>a()</script>', 'none'), '<script>a()</script>')
  const gated = gateByConsent('<script async src="https://x.test/a.js"></script><script type="text/javascript">b()</script><script type="application/ld+json">{}</script><iframe src="https://y.test"></iframe>', 'marketing')
  assert.match(gated, /<script type="text\/plain" data-consent="marketing" async src="https:\/\/x.test\/a.js">/)
  assert.match(gated, /<script type="text\/plain" data-consent="marketing"\s*>b\(\)/)
  assert.match(gated, /<script type="application\/ld\+json">\{\}/, 'data blocks stay as they are')
  assert.match(gated, /<iframe data-consent="marketing" data-src="https:\/\/y.test">/)
})

test('verification codes: bare code or whole tag, rejected when unsafe, escaped in the tag', () => {
  assert.equal(normalizeVerification('<meta name="google-site-verification" content="abc_DEF-123" />'), 'abc_DEF-123')
  assert.equal(normalizeVerification('  xyz=  '), 'xyz=')
  assert.equal(normalizeVerification(''), '')
  assert.equal(normalizeVerification('"><script>'), null)
  const tags = verificationTags({ google: 'g1', bing: 'b1', meta: 'm1', pinterest: 'p1', yandex: 'y1' })
  assert.match(tags, /<meta name="google-site-verification" content="g1">/)
  assert.match(tags, /<meta name="msvalidate.01" content="b1">/)
  assert.match(tags, /<meta name="facebook-domain-verification" content="m1">/)
  assert.match(tags, /<meta name="p:domain_verify" content="p1">/)
  assert.match(tags, /<meta name="yandex-verification" content="y1">/)
  assert.throws(() => marketingConfigSchema.parse({ verification: { google: '"><img src=x onerror=1>' } }))
})

test('renderPage: public ids only, never test codes; GTM noscript only without consent', () => {
  const config = marketingConfigSchema.parse({
    respectConsent: true,
    ga4: { enabled: true, measurementId: 'G-ABC1234', serverSide: true },
    gtm: { enabled: true, containerId: 'GTM-AB12CD' },
    meta: { enabled: true, pixelId: '1234567890', serverSide: true, testEventCode: 'TEST12345' },
    tiktok: { enabled: true, pixelId: 'CABCDEFGHIJ1234567', serverSide: false, testEventCode: 'TEST67890' },
    verification: { google: 'gverify' },
    seo: { organization: { name: 'Demo Shop' }, twitterSite: 'demoshop' },
  })
  const page = renderPage({ config, snippets: [], seo: null, page: { path: '/' }, origin: 'https://demo.example', shopName: 'Demo' })
  assert.equal(page.tracking, true)
  assert.match(page.head, /google-site-verification" content="gverify"/)
  assert.match(page.head, /<script type="application\/json" id="softo-marketing">/)
  assert.match(page.head, /window\.softoTrack=window\.softoTrack\|\|/)
  assert.ok(!page.head.includes('TEST12345') && !page.head.includes('TEST67890'), 'test event codes stay on the server')
  const json = JSON.parse(/id="softo-marketing">(.*?)<\/script>/.exec(page.head)![1]!)
  assert.deepEqual(json, { ga4: 'G-ABC1234', gtm: 'GTM-AB12CD', meta: '1234567890', tiktok: 'CABCDEFGHIJ1234567', consent: true, loading: 'idle', server: { meta: true, tiktok: false, ga4: true } })
  assert.equal(page.bodyStart, '', 'no GTM noscript while consent is required')
  assert.equal(page.seo.twitterSite, '@demoshop')
  assert.equal((page.jsonLd[0] as { name: string }).name, 'Demo Shop', 'Organization on the home page')

  const open = renderPage({ config: { ...config, respectConsent: false }, snippets: [], seo: null, page: { path: '/products/x' }, origin: 'https://demo.example', shopName: 'Demo' })
  assert.match(open.bodyStart, /googletagmanager\.com\/ns\.html\?id=GTM-AB12CD/)
  assert.equal(open.jsonLd.length, 0, 'Organization only on the home page')

  const none = renderPage({ config: marketingConfigSchema.parse({}), snippets: [], seo: null, page: { path: '/' }, origin: 'https://demo.example', shopName: '' })
  assert.equal(none.tracking, false)
  assert.equal(none.head, '')
})

test('renderPage: per-page SEO override, robots and custom JSON-LD', () => {
  const config = marketingConfigSchema.parse({ seo: { titleTemplate: '%s | Demo', customJsonLd: '{"@type":"WebPage","name":"x"}' } })
  const page = renderPage({
    config,
    snippets: [],
    seo: { title: 'Red shirt', description: 'A red shirt', canonical: 'https://demo.example/products/red', noindex: true, nofollow: false, socialTitle: null, socialDescription: null, socialImage: null, jsonLd: '[{"@type":"Thing","name":"t"}]', hreflang: [{ lang: 'bn', url: 'https://demo.example/bn/products/red' }] },
    page: { path: '/products/red', template: 'product', handle: 'red' },
    origin: 'https://demo.example',
    shopName: 'Demo',
  })
  assert.equal(page.seo.title, 'Red shirt')
  assert.equal(page.seo.titleTemplate, '%s | Demo')
  assert.equal(page.seo.robots, 'noindex,follow')
  assert.equal(page.seo.hreflang.length, 1)
  assert.deepEqual(page.jsonLd.map((j) => (j as { '@type': string })['@type']), ['WebPage', 'Thing'])
  assert.equal((page.jsonLd[0] as { '@context': string })['@context'], 'https://schema.org')
})

test('validateJsonLd reports readable errors', () => {
  assert.deepEqual(validateJsonLd(''), { ok: true, value: [] })
  assert.equal(validateJsonLd('{bad').ok, false)
  assert.equal(validateJsonLd('[1]').ok, false)
  assert.equal(validateJsonLd('{"name":"x"}').ok, false)
  const ok = validateJsonLd('{"@type":"FAQPage"}')
  assert.equal(ok.ok, true)
})

test('seoTargetsFor: resource first, then the path', () => {
  assert.deepEqual(seoTargetsFor({ path: '/products/red/', template: 'product', handle: 'red' }), [
    { target: 'product', key: 'red' },
    { target: 'path', key: '/products/red' },
  ])
  assert.deepEqual(seoTargetsFor({ path: '/pages/offer', template: 'page.landing', handle: 'offer' }).map((t) => t.target), ['page', 'landing', 'path'])
})
