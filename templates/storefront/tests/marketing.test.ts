// The shop's marketing settings (modules/marketing) on a rendered page: verification tags, the tracking bus and
// track.js, SEO overrides on top of core/seo's tags, FAQPage from KS BootShop's real FAQ section, and the owner's
// body code. Built from the same pieces as theme.render, with the answer of /api/marketing/page as a fixture.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Shop } from '@shopnex/storefront-sdk'
import { SafeHtml } from '../src/core/drops'
import { RENDER, createLiquid, type RenderData, type SectionObject } from '../src/core/liquid'
import { adjustSeoTags, applyMeta, faqJsonLd, finishHtml, headHtml, type MarketingPage } from '../src/core/marketing'
import { seoTags } from '../src/core/seo'
import type { ThemePage } from '../src/core/theme'

const dir = fileURLToPath(new URL('../themes/ks-bootshop', import.meta.url))
const url = new URL('https://demo.example/')
const home = { template: 'index' } as unknown as ThemePage
const shop = { name: 'Demo Shop' } as unknown as Shop

const promo = (over: Partial<MarketingPage> = {}): MarketingPage => ({
  head: [
    '<meta name="google-site-verification" content="demo-google-code">',
    '<meta name="msvalidate.01" content="demo-bing-code">',
    '<script type="application/json" id="softo-marketing">{"ga4":"G-DEMO1234","gtm":null,"meta":"1234567890","tiktok":null,"consent":true,"loading":"idle","server":{"meta":true,"tiktok":false,"ga4":false}}</script>',
    '<script>window.softoTrack=window.softoTrack||function(){(window.softoTrack.q=window.softoTrack.q||[]).push(arguments)};</script>',
    '<!-- softo:Hotjar -->\n<script type="text/plain" data-consent="analytics">hj()</script>',
  ].join('\n'),
  bodyStart: '<!-- softo:Start -->\n<div id="owner-start"></div>',
  bodyEnd: '<!-- softo:End -->\n<script>ownerEnd()</script>',
  tracking: true,
  seo: {
    title: null,
    titleTemplate: '%s | Demo Shop',
    description: null,
    canonical: '/',
    robots: null,
    image: null,
    socialTitle: 'Summer sale – Demo Shop',
    socialDescription: 'Up to 40% off',
    twitterSite: '@demoshop',
    hreflang: [{ lang: 'bn', url: 'https://demo.example/bn/' }],
    defaultDescription: 'Demo shop default description',
    defaultImage: 'https://demo.example/og.jpg',
  },
  jsonLd: [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      '@id': 'https://demo.example/#organization',
      name: 'Demo Shop',
      url: 'https://demo.example/',
      telephone: '+8801700000000',
    },
  ],
  schema: { searchAction: true, faq: true },
  ...over,
})

async function faqSection() {
  const block = (id: string, question: string, answer: string) => ({ id, type: 'question', settings: { question, answer }, shopify_attributes: new SafeHtml(`data-block-id="${id}"`) })
  const s: SectionObject = {
    id: 's1',
    type: 'faq',
    settings: { heading: 'FAQ', background: 'ks-bg-body', padding: 'ks-py-md' },
    blocks: [block('a', 'Do you deliver to Dhaka?', 'Yes, in 1–2 days.'), block('b', 'Can I return it?', 'Within 7 days & free.')],
    block_order: ['a', 'b'],
  }
  const liquid = createLiquid('ks-bootshop', dir)
  const data: RenderData = { sections: () => [s], section: () => null }
  return liquid.parseAndRender("{% sections 'home' %}", {}, { globals: { [RENDER]: data, collections: [] } }) as Promise<string>
}

async function page(m: MarketingPage | null) {
  const liquid = createLiquid('ks-bootshop', dir)
  const header = [...adjustSeoTags(seoTags(home, url, shop, false), m, url.origin), ...headHtml(m, '/shopnex/track.js?v=1', home)]
  const html = await liquid.parseAndRender(
    '<!doctype html><html><head><title>{{ title }}</title><meta property="og:title" content="{{ title }}">{{ content_for_header }}</head><body class="x">{{ content_for_layout }}</body></html>',
    { title: 'Home', content_for_header: new SafeHtml(header.join('\n')), content_for_layout: new SafeHtml(await faqSection()) },
  )
  return finishHtml(html, m)
}

const headOf = (html: string) => html.slice(html.indexOf('<head>'), html.indexOf('</head>'))
const bodyOf = (html: string) => html.slice(html.indexOf('<body'))

describe('marketing on a rendered page', () => {
  test('verification, the tracking bus, track.js and the owner head code are in <head>', async () => {
    const head = headOf(await page(promo()))
    assert.match(head, /<meta name="google-site-verification" content="demo-google-code">/)
    assert.match(head, /<meta name="msvalidate.01" content="demo-bing-code">/)
    assert.match(head, /<script type="application\/json" id="softo-marketing">\{"ga4":"G-DEMO1234"/)
    assert.match(head, /window\.softoTrack=window\.softoTrack\|\|/)
    assert.match(head, /<script type="module" src="\/shopnex\/track\.js\?v=1"><\/script>/)
    assert.match(head, /<script type="application\/json" id="softo-page">\{"template":"index"\}<\/script>/)
    assert.match(head, /data-consent="analytics">hj\(\)/)
  })

  test('SEO: one canonical, hreflang, twitter:site, SearchAction on WebSite, Organization and FAQPage', async () => {
    const html = await page(promo())
    const head = headOf(html)
    assert.equal(head.match(/rel="canonical"/g)?.length, 1)
    assert.match(head, /<link rel="canonical" href="https:\/\/demo\.example\/">/)
    assert.match(head, /<link rel="alternate" hreflang="bn" href="https:\/\/demo\.example\/bn\/">/)
    assert.match(head, /<meta name="twitter:site" content="@demoshop">/)
    const ld = [...head.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]!))
    const types = ld.map((d) => d['@type'])
    assert.deepEqual(types.filter((t) => t === 'WebSite').length, 1, 'core’s WebSite is adjusted, not repeated')
    assert.equal(ld.find((d) => d['@type'] === 'WebSite').potentialAction['@type'], 'SearchAction')
    assert.equal(types.filter((t) => t === 'Organization').length, 1, 'core’s Organization is adjusted, not repeated')
    assert.equal(ld.find((d) => d['@type'] === 'Organization').telephone, '+8801700000000', 'the owner’s details are kept')
    const faq = ld.find((d) => d['@type'] === 'FAQPage')
    assert.deepEqual(
      faq.mainEntity.map((q: { name: string; acceptedAnswer: { text: string } }) => [q.name, q.acceptedAnswer.text]),
      [
        ['Do you deliver to Dhaka?', 'Yes, in 1–2 days.'],
        ['Can I return it?', 'Within 7 days & free.'],
      ],
    )
    assert.match(head, /<meta property="og:title" content="Summer sale – Demo Shop">/)
    assert.equal(head.match(/property="og:title"/g)?.length, 1, 'the theme’s og:title is replaced')
    assert.match(head, /<meta name="twitter:description" content="Up to 40% off">/)
  })

  test('body code right after <body> and before </body>', async () => {
    const body = bodyOf(await page(promo()))
    assert.match(body, /^<body class="x">\n<!-- softo:Start -->\n<div id="owner-start"><\/div>/)
    assert.match(body, /<script>ownerEnd\(\)<\/script>\n?<\/body>/)
  })

  test('without marketing settings the page is exactly what it was', async () => {
    const html = await page(null)
    assert.doesNotMatch(html, /softo|FAQPage|track\.js/)
  })

  test('no tracking: no bus, no track.js', async () => {
    const head = headOf(await page(promo({ tracking: false, head: '' })))
    assert.doesNotMatch(head, /softo-page|track\.js/)
  })

  test('title template and the shop’s default description and image', () => {
    const meta = { title: 'Red shirt', description: null as string | null, image: null as string | null }
    applyMeta(meta, promo())
    assert.deepEqual(meta, { title: 'Red shirt | Demo Shop', description: 'Demo shop default description', image: 'https://demo.example/og.jpg' })
    const own = { title: 'Red shirt', description: 'Own', image: null as string | null }
    applyMeta(own, promo({ seo: { ...promo().seo, title: 'Custom title' } }))
    assert.equal(own.title, 'Custom title')
    assert.equal(own.description, 'Own')
  })

  test('a page core marks noindex stays noindex whatever the owner sets', () => {
    const tags = adjustSeoTags(['<meta name="robots" content="noindex">'], promo({ seo: { ...promo().seo, robots: 'index,nofollow' } }), url.origin)
    assert.equal(tags.filter((t) => t.includes('name="robots"')).length, 1)
    assert.match(tags[0]!, /content="noindex,nofollow"/)
  })

  test('FAQ text cannot break out of the JSON-LD script', () => {
    const faq = faqJsonLd('<button data-faq-question>&lt;/script&gt;&lt;script&gt;x</button><div data-faq-answer>a</div>')!
    const tags = finishHtml('<html><head></head><body></body></html>', promo({ bodyStart: '', bodyEnd: '' }))
    assert.equal((faq.mainEntity as { name: string }[])[0]!.name, '</script><script>x')
    assert.doesNotMatch(tags, /FAQPage/, 'no FAQ on the page: no FAQPage')
    const html = finishHtml('<html><head></head><body><button data-faq-question>&lt;/script&gt;x</button><div data-faq-answer>a</div></body></html>', promo({ bodyStart: '', bodyEnd: '' }))
    assert.equal(headOf(html).match(/<\/script>/g)?.length, 1)
  })
})
