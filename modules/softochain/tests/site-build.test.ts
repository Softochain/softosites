// A4: the AI site build, on the embedded database with the AI mocked (the platform pool answers from a stub) and the
// theme read from the bundled ks-bootshop theme. Covers: the AI's site lands as the published preview (theme colours,
// fonts, home sections checked against the library's schemas), About page, menu, SEO and draft products; one job per
// shop; unsafe answers (custom HTML, off-shop links) dropped; the category template when the AI fails or there is no
// description; retries and the failed state when the theme can't be read.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { shopLifecycle: life, siteBuild } = await import('../src')
const { aiMeter, PlatformAi, setPlatformAi } = await import('@shopnex/ai')
const { DEFAULT_TIMING } = await import('../../ai/src/platform/pool')
const { themeService } = await import('@shopnex/theme')
const { menuService, pageService } = await import('@shopnex/content')
const { productService } = await import('@shopnex/catalog')
const { parseThemeManifest, withSectionLibrary } = await import('@shopnex/storefront-sdk/theme')
const { shops } = await import('@shopnex/core/schema')
const { softochainSiteBuilds } = await import('../src/softochain.schema')
const { eq } = await import('drizzle-orm')

const raw = JSON.parse(
  readFileSync(new URL('../../../templates/storefront/themes/ks-bootshop/theme.json', import.meta.url), 'utf8'),
)
const parsed = parseThemeManifest(raw)
if (!parsed.success) throw new Error('ks-bootshop theme.json does not parse')
const THEME = withSectionLibrary(parsed.themes[0]!)

const spec = (over: Record<string, unknown> = {}) => ({
  siteName: 'রঙিন শাড়ি ঘর',
  tagline: 'হাতে বোনা শাড়ি',
  palette: { primary: '#AA3355', background: '#FFFDF8', text: '#222222' },
  fonts: { heading: 'Playfair Display', body: 'Lato' },
  sections: [
    {
      type: 'lib-hero',
      name: 'Hero',
      settings: [
        { id: 'heading', value: 'হাতে বোনা জামদানি' },
        { id: 'text', value: '<b>সারা দেশে</b> ডেলিভারি' },
        { id: 'button_label', value: 'কিনুন' },
        { id: 'button_link', value: 'https://evil.example/phish' },
      ],
      blocks: [],
    },
    {
      type: 'lib-custom-html',
      name: 'Bad',
      settings: [{ id: 'html', value: '<script>alert(1)</script>' }],
      blocks: [],
    },
    {
      type: 'lib-faq',
      name: 'FAQ',
      settings: [{ id: 'heading', value: 'প্রশ্ন' }],
      blocks: [
        {
          type: 'question',
          settings: [
            { id: 'question', value: 'ডেলিভারি কবে?' },
            { id: 'answer', value: '২–৪ দিন' },
          ],
        },
      ],
    },
  ],
  about: { title: 'আমাদের কথা', paragraphs: ['আমরা <i>তাঁতিদের</i> সাথে কাজ করি।'] },
  products: [
    { title: 'লাল জামদানি', description: 'হাতে বোনা', productType: 'শাড়ি', price: 4500 },
    { title: 'নীল টাঙ্গাইল', description: '', productType: 'শাড়ি', price: 2200.5 },
  ],
  menu: { home: 'হোম', shop: 'শাড়ি', about: 'আমাদের কথা' },
  footerText: '© রঙিন শাড়ি ঘর',
  seo: { title: 'রঙিন শাড়ি ঘর | জামদানি', description: 'হাতে বোনা শাড়ি অনলাইনে' },
  ...over,
})

let calls = 0
let reply: () => Response
const answer = (text: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 700 },
      modelVersion: 'gemini-test',
    }),
    { status: 200 },
  )
function usePlatform() {
  setPlatformAi(
    new PlatformAi(
      {
        keys: { gemini: ['g-key-test'], groq: [] },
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

const kinds: string[] = []
let themeFails = false
before(async () => {
  await fx.prepareDatabase()
  aiMeter.on('site-build-test', (_conn, p) => {
    if (p.phase === 'reserve') kinds.push(p.kind)
  })
})
beforeEach(async () => {
  await fx.cleanup()
  calls = 0
  kinds.length = 0
  themeFails = false
  reply = () => answer(JSON.stringify(spec()))
  usePlatform()
  siteBuild.setThemeSource(async () => {
    if (themeFails) throw new Error('storefront unreachable')
    return [THEME]
  })
})
afterEach(() => {
  setPlatformAi(null)
  siteBuild.setThemeSource(null)
})
after(fx.cleanup)

let project = 96000
const preview = (over: Partial<Parameters<typeof life.createPreview>[0]> = {}) =>
  life.createPreview({
    project_no: ++project,
    kind: 'store',
    name: 'My shop',
    prompt: 'আমি হাতে বোনা জামদানি শাড়ি বিক্রি করি',
    ...over,
  })
const buildRow = async (shopId: string) =>
  (await db.select().from(softochainSiteBuilds).where(eq(softochainSiteBuilds.shopId, shopId)))[0]!

describe('AI site build', () => {
  test('a new preview queues one build; the view shows it', async () => {
    const v = await preview()
    assert.equal(v.build?.status, 'queued')
    assert.equal(await siteBuild.startSiteBuild(v.shop_id), false, 'a second start is a no-op')
  })

  test('the AI site becomes the published preview: theme, home sections, about, menu, SEO, draft products', async () => {
    const v = await preview()
    const out = await siteBuild.runSiteBuild(v.shop_id)
    assert.equal(out.status, 'succeeded')
    assert.equal(calls, 1)
    assert.deepEqual(kinds, ['build'], 'counted as an AI build in the plan quota')

    const live = await themeService.getLive(v.shop_id, db)
    assert.ok(live?.published, 'a live, published theme copy')
    assert.equal(live.themeId, THEME.id)
    const doc = live.published!
    assert.equal(doc.settings.color_primary, '#aa3355')
    assert.equal(doc.settings.color_body_bg, '#fffdf8')
    assert.equal(doc.settings.font_headings, 'Playfair Display')
    assert.equal(doc.settings.font_body, 'Lato')
    const home = doc.pages.home!.sections
    const types = home.map((s) => s.type)
    assert.ok(types.includes('lib-hero') && types.includes('lib-faq'))
    assert.ok(!types.includes('lib-custom-html'), 'custom HTML is never generated')
    const hero = home.find((s) => s.type === 'lib-hero')!
    assert.equal(hero.settings.heading, 'হাতে বোনা জামদানি')
    assert.equal(hero.settings.text, 'সারা দেশে ডেলিভারি', 'HTML stripped from copy')
    assert.notEqual(hero.settings.button_link, 'https://evil.example/phish', 'links stay on the shop')
    const faq = home.find((s) => s.type === 'lib-faq')!
    assert.equal(faq.blocks?.[0]?.settings.question, 'ডেলিভারি কবে?')

    const [shop] = await db.select().from(shops).where(eq(shops.id, v.shop_id))
    assert.equal(shop!.name, 'রঙিন শাড়ি ঘর', 'a placeholder name is replaced')
    assert.equal(shop!.seoTitle, 'রঙিন শাড়ি ঘর | জামদানি')

    const about = (await pageService.list(v.shop_id, db)).find((p) => p.handle === 'about')!
    assert.ok(about.bodyHtml?.includes('<p>আমরা তাঁতিদের সাথে কাজ করি।</p>'))
    const menu = await menuService.getByHandle(v.shop_id, 'main-menu', db)
    assert.deepEqual(
      menu!.items.map((i) => [i.title, i.type]),
      [
        ['হোম', 'frontpage'],
        ['শাড়ি', 'catalog'],
        ['আমাদের কথা', 'page'],
      ],
    )

    const products = await productService.list(v.shop_id, { limit: 10, offset: 0 } as never, db)
    const rows = (Array.isArray(products) ? products : (products as { items: { status: string }[] }).items) as {
      status: string
    }[]
    assert.equal(rows.length, 2)
    assert.ok(
      rows.every((p) => p.status === 'draft'),
      'starter products are drafts',
    )

    const view = await life.getView(db, v.shop_id)
    assert.equal(view.build?.status, 'succeeded')
  })

  test('idempotent: a second run builds nothing more', async () => {
    const v = await preview()
    await siteBuild.runSiteBuild(v.shop_id)
    await siteBuild.runSiteBuild(v.shop_id)
    assert.equal(calls, 1)
    assert.equal(await productService.countUpTo(v.shop_id, 10, db), 2)
    assert.equal((await themeService.list(v.shop_id, db)).length, 1)
  })

  test('a site that does not sell gets no products and no shop link', async () => {
    const v = await preview({ kind: 'business', category: 'business', name: 'Dhaka Consulting', language: 'en' })
    reply = () => answer(JSON.stringify(spec({ siteName: 'X', menu: { home: 'Home', shop: 'Shop', about: 'About' } })))
    assert.equal((await siteBuild.runSiteBuild(v.shop_id)).status, 'succeeded')
    assert.equal(await productService.countUpTo(v.shop_id, 10, db), 0)
    const menu = await menuService.getByHandle(v.shop_id, 'main-menu', db)
    assert.deepEqual(
      menu!.items.map((i) => i.type),
      ['frontpage', 'page'],
    )
    const [shop] = await db.select().from(shops).where(eq(shops.id, v.shop_id))
    assert.equal(shop!.name, 'Dhaka Consulting', 'a real name is kept')
  })

  test('an invalid AI answer falls back to the category template', async () => {
    const v = await preview({ category: 'restaurant', kind: 'business', name: 'Kacchi House' })
    reply = () => answer('not json at all')
    const out = await siteBuild.runSiteBuild(v.shop_id)
    assert.equal(out.status, 'fallback')
    const row = await buildRow(v.shop_id)
    assert.ok(row.error, 'the AI error is kept')
    const live = await themeService.getLive(v.shop_id, db)
    const hero = live!.published!.pages.home!.sections.find((s) => s.type === 'lib-hero')!
    assert.equal(hero.settings.heading, 'Kacchi House')
    assert.equal(hero.settings.button_link, '/pages/about')
    assert.deepEqual(kinds, ['build'])
  })

  test('no description: the template, without asking the AI', async () => {
    const v = await preview({ prompt: null, language: 'en', name: 'Plain Store' })
    assert.equal((await siteBuild.runSiteBuild(v.shop_id)).status, 'fallback')
    assert.equal(calls, 0)
    const live = await themeService.getLive(v.shop_id, db)
    assert.ok(live!.published!.pages.home!.sections.some((s) => s.type === 'lib-trust-badges'))
  })

  test('every template passes the section checks in both languages', () => {
    for (const cat of [
      'ecommerce',
      'business',
      'portfolio',
      'blog',
      'restaurant',
      'education',
      'nonprofit',
      'other',
    ] as const) {
      for (const lang of ['bn', 'en'] as const) {
        const { sections } = siteBuild.themeDocument(
          THEME,
          siteBuild.templateSpec(cat, lang, 'Shop', cat === 'ecommerce'),
        )
        assert.equal(sections, 5, `${cat}/${lang}`)
      }
    }
  })

  test('a theme that cannot be read: retried, then failed; a retry starts it again', async () => {
    const v = await preview()
    themeFails = true
    for (let i = 0; i < siteBuild.MAX_ATTEMPTS - 1; i++)
      assert.equal((await siteBuild.runSiteBuild(v.shop_id)).status, 'queued')
    assert.equal((await siteBuild.runSiteBuild(v.shop_id)).status, 'failed')
    assert.equal((await life.getView(db, v.shop_id)).build?.status, 'failed')
    themeFails = false
    assert.equal(await siteBuild.retrySiteBuild(v.shop_id, { wait: true }), true)
    assert.equal((await buildRow(v.shop_id)).status, 'succeeded')
    assert.equal(await siteBuild.retrySiteBuild(v.shop_id), false, 'only a failed build restarts')
  })

  test('the sweeper resumes stale jobs and fails those out of attempts', async () => {
    const v = await preview()
    const old = new Date(Date.now() - 60 * 60 * 1000)
    await db
      .update(softochainSiteBuilds)
      .set({ status: 'running', attempts: siteBuild.MAX_ATTEMPTS, updatedAt: old })
      .where(eq(softochainSiteBuilds.shopId, v.shop_id))
    await siteBuild.resumeStaleBuilds()
    assert.equal((await buildRow(v.shop_id)).status, 'failed')
  })
})
