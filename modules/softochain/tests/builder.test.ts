// The chat builder (builder.ts), on the embedded database with the AI mocked like site-build.test.ts. Covers: the first
// message builds and publishes the site and streams turn → steps → reply → done; a follow-up edits only the draft (the
// storefront keeps the published site) until Publish; undo and restore; an AI failure or a used-up daily quota changes
// nothing and ends with an error event; the brief keeps the original description and the latest changes; attachments
// land in logo/image settings; staff of an unmanaged shop get `managed: false`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'

const { db } = fx
const { shopLifecycle: life, siteBuild, builderService: builder } = await import('../src')
const { PlatformAi, setPlatformAi } = await import('@shopnex/ai')
const { DEFAULT_TIMING } = await import('../../ai/src/platform/pool')
const { themeService } = await import('@shopnex/theme')
const { parseThemeManifest, withSectionLibrary } = await import('@shopnex/storefront-sdk/theme')
const { softochainBuilderTurns } = await import('../src/softochain.schema')
const { eq } = await import('drizzle-orm')

const raw = JSON.parse(readFileSync(new URL('../../../templates/storefront/themes/ks-bootshop/theme.json', import.meta.url), 'utf8'))
const parsed = parseThemeManifest(raw)
if (!parsed.success) throw new Error('ks-bootshop theme.json does not parse')
const THEME = withSectionLibrary(parsed.themes[0]!)

const spec = (over: Record<string, unknown> = {}) => ({
  siteName: 'Rongin Sari Ghor',
  tagline: 'Handwoven saris',
  palette: { primary: '#AA3355', background: '#FFFDF8', text: '#222222' },
  fonts: { heading: 'Playfair Display', body: 'Lato' },
  sections: [
    { type: 'lib-hero', name: 'Hero', settings: [{ id: 'heading', value: 'Handwoven Jamdani' }], blocks: [] },
    { type: 'lib-faq', name: 'FAQ', settings: [{ id: 'heading', value: 'Questions' }], blocks: [] },
  ],
  about: { title: 'About us', paragraphs: ['We work with weavers.'] },
  products: [],
  menu: { home: 'Home', shop: 'Saris', about: 'About' },
  footerText: '© Rongin',
  seo: { title: 'Rongin Sari Ghor', description: 'Handwoven saris online' },
  ...over,
})

let calls = 0
const prompts: string[] = []
let reply: () => Response
const answer = (text: string) =>
  new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 }, modelVersion: 'gemini-test' }),
    { status: 200 },
  )

before(async () => {
  await fx.prepareDatabase()
})
beforeEach(async () => {
  await fx.cleanup()
  calls = 0
  prompts.length = 0
  reply = () => answer(JSON.stringify(spec()))
  builder.setStreamDelay(0)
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
      async (_url: unknown, init?: { body?: unknown }) => {
        calls++
        prompts.push(String(init?.body ?? ''))
        return reply()
      },
    ),
  )
  siteBuild.setThemeSource(async () => [THEME])
})
afterEach(() => {
  setPlatformAi(null)
  siteBuild.setThemeSource(null)
})
after(fx.cleanup)

let project = 97000
const preview = (prompt: string | undefined = 'I sell handwoven jamdani saris') =>
  life.createPreview({ project_no: ++project, kind: 'store', name: 'My shop', ...(prompt !== undefined && { prompt }) })

async function run(shopId: string, message: string, attachments?: { url: string; kind: 'logo' | 'image' }[]) {
  const events: Awaited<ReturnType<typeof builder.chat>['next']> extends never ? never : unknown[] = []
  for await (const e of builder.chat(shopId, null, { message, ...(attachments && { attachments }) })) events.push(e)
  return events as Array<{ type: string; [k: string]: unknown }>
}

describe('chat builder: pure helpers', () => {
  test('languageOf: Bangla script answers in Bangla, Latin in English, UI defaults to en', () => {
    assert.equal(builder.builderUiLanguage({ language: 'bn' } as never), 'en')
    assert.equal(builder.languageOf('আমার দোকান', { language: 'en' } as never), 'bn')
    assert.equal(builder.languageOf('make the header green', { language: 'bn' } as never), 'en')
    assert.equal(builder.languageOf('123', { language: 'en' } as never), 'en')
    assert.equal(builder.languageOf('123', { language: 'bn' } as never), 'en')
  })

  test('sectionLabels names home/static sections cleanly and numbers duplicates', () => {
    const labels = builder.sectionLabels({
      settings: {},
      pages: {
        home: {
          sections: [
            { id: 'h1', type: 'lib-hero-split', settings: {} },
            { id: 'f1', type: 'lib-faq', settings: {} },
            { id: 'f2', type: 'lib-faq', settings: {} },
          ],
        },
        static: { sections: [{ id: 'hdr', type: 'header', settings: {} }] },
      },
    } as never)
    assert.deepEqual(labels, [
      { id: 'h1', name: 'Hero split', addable: false },
      { id: 'f1', name: 'Faq 1', addable: false },
      { id: 'f2', name: 'Faq 2', addable: false },
      { id: 'hdr', name: 'Header', addable: false },
    ])
  })

  test('replaceSettingText prefers block, then section, then global settings and matches trimmed values', () => {
    const block = { heading: 'Save now' }
    const section = { heading: 'Save now' }
    const global = { heading: '  Save now  ' }
    assert.equal(builder.replaceSettingText([[block], [section], [global]], 'Save now', 'Shop now'), true)
    assert.equal(block.heading, 'Shop now')
    assert.equal(section.heading, 'Save now')
    assert.equal(global.heading, '  Save now  ')

    assert.equal(builder.replaceSettingText([[section], [global]], 'Save now', 'Buy now'), true)
    assert.equal(section.heading, 'Buy now')
    assert.equal(global.heading, '  Save now  ')

    assert.equal(builder.replaceSettingText([[global]], 'Save now', 'Order now'), true)
    assert.equal(global.heading, 'Order now')

    assert.equal(builder.replaceSettingText([[global]], 'Missing text', 'X'), false)
  })

  test('composeBrief keeps the original description and lists changes in order; trims the oldest past the cap', () => {
    assert.equal(builder.composeBrief('A tea shop', []), 'A tea shop')
    const b = builder.composeBrief('A tea shop', ['make it green', 'add pricing'])
    assert.match(b, /^A tea shop\n\nChanges the owner asked for/)
    assert.ok(b.indexOf('make it green') < b.indexOf('add pricing'))
    // no original: the first message is the description
    assert.equal(builder.composeBrief(null, ['A bakery in Dhaka']), 'A bakery in Dhaka')
    const many = Array.from({ length: 200 }, (_, i) => `change number ${i} ${'x'.repeat(40)}`)
    const capped = builder.composeBrief('Original', many)
    assert.ok(capped.length <= 2000)
    assert.ok(capped.startsWith('Original'))
    assert.ok(capped.includes('change number 199'), 'the latest change is kept')
    assert.ok(!capped.includes('change number 0 '), 'the oldest change goes first')
  })

  test('placeAttachments: logo into a logo setting, images into empty image settings, unsafe URLs ignored', () => {
    const doc = {
      settings: { logo: '', logo_width: 120 },
      pages: { home: { sections: [{ id: 's1', type: 'lib-hero', settings: { heading: 'x', image: '' } }] } },
    } as never
    const out = builder.placeAttachments(doc, [
      { url: 'https://aisitebuilder.softochain.com/files/logo.png', kind: 'logo' },
      { url: 'https://evil.example/steal.png', kind: 'logo' },
      { url: '//evil.example/proto.png', kind: 'image' },
      { url: '/files/hero.jpg', kind: 'image' },
      { url: 'javascript:alert(1)', kind: 'image' },
    ]) as unknown as { settings: Record<string, unknown>; pages: { home: { sections: { settings: Record<string, unknown> }[] } } }
    assert.equal(out.settings.logo, 'https://aisitebuilder.softochain.com/files/logo.png')
    assert.equal(out.settings.logo_width, 120)
    assert.equal(out.pages.home.sections[0]!.settings.image, '/files/hero.jpg')
    assert.equal(builder.isAllowedAttachmentUrl('https://evil.example/x.png'), false)
    assert.equal(builder.isAllowedAttachmentUrl('//evil.example/x.png'), false)
    assert.equal(builder.isAllowedAttachmentUrl('https://shop1.aisitebuilder.softochain.com/media/a.webp'), true)
    assert.equal(builder.isAllowedAttachmentUrl('/files/hero.jpg'), true)
    assert.equal((doc as { settings: { logo: string } }).settings.logo, '', 'the input is not mutated')
  })

  test('isLogoOnlyRequest matches pure logo requests (en/Banglish/bn) and rejects mixed edits', () => {
    const logo = [{ url: 'https://aisitebuilder.softochain.com/api/files/logo.jpg', kind: 'logo' as const }]
    const oneImage = [{ url: 'https://aisitebuilder.softochain.com/api/files/logo.jpg', kind: 'image' as const }]
    for (const msg of [
      'ei logo add koro',
      'ei logo ta add koro',
      'logo add koro',
      'ei logo boshaw',
      'ei logo daw',
      'logo add kore dao',
      'header e ei logo add koro',
      'add this logo',
      'use this logo',
      'set logo',
      'please add my logo to the header',
      'set this as my logo',
      'এই লোগো দাও',
      'লোগো বসাও',
      'এই লোগোটা যোগ করো',
      'সাইটে লোগো অ্যাড করো',
    ]) {
      assert.equal(builder.isLogoOnlyRequest(msg, logo), true, `expected true for: ${msg}`)
    }
    assert.equal(builder.isLogoOnlyRequest('ei logo add koro', oneImage), true, 'single image treated as logo')
    for (const msg of [
      'ei logo add koro ar header green koro',
      'add this logo and change color to red',
      'add this logo with a new tagline',
      'add pricing section',
      'make the logo bigger',
      'change logo size to 200px',
      'logo add koro, font change koro',
      'এই লোগো দাও আর রং নীল করো',
    ]) {
      assert.equal(builder.isLogoOnlyRequest(msg, logo), false, `expected false for: ${msg}`)
    }
    assert.equal(builder.isLogoOnlyRequest('add this logo', []), false)
    assert.equal(builder.isLogoOnlyRequest('add this logo', [{ url: 'https://evil.example/a.png', kind: 'logo' }]), false)
    assert.equal(builder.isLogoOnlyRequest('add this logo', [...logo, ...oneImage]), false)
    assert.equal(
      builder.isLogoOnlyRequest('add this logo', [
        { url: 'https://aisitebuilder.softochain.com/a.jpg', kind: 'image' },
        { url: 'https://aisitebuilder.softochain.com/b.jpg', kind: 'image' },
      ]),
      false,
    )
  })

  test('placeAttachments finds logo from ThemeDefinition when omitted from doc.settings', () => {
    const doc = { settings: {}, pages: { home: { sections: [] } } } as never
    const out = builder.placeAttachments(doc, [{ url: 'https://aisitebuilder.softochain.com/files/logo.webp', kind: 'logo' }], THEME) as unknown as {
      settings: Record<string, unknown>
    }
    assert.equal(out.settings.logo, 'https://aisitebuilder.softochain.com/files/logo.webp')
  })

  test('replyFor answers in the customer language and names the sections', () => {
    const s = spec() as never
    assert.match(builder.replyFor(s, 'build', 'en', 2), /I built "Rongin Sari Ghor"[\s\S]*Hero, FAQ/)
    assert.match(builder.replyFor(s, 'edit', 'bn', 2), /পরিবর্তন[\s\S]*Publish/)
  })
})

describe('chat builder: conversation', () => {
  test('the first message builds and publishes the site, streaming turn → steps → reply → done', async () => {
    const v = await preview()
    const events = await run(v.shop_id, 'I sell handwoven jamdani saris from Tangail')
    const types = events.map((e) => e.type)
    assert.equal(types[0], 'turn')
    assert.equal(types.at(-1), 'done')
    const steps = events.filter((e) => e.type === 'step').map((e) => `${e.step}:${e.state}`)
    assert.deepEqual(steps, ['read:active', 'read:done', 'design:active', 'design:done', 'apply:active', 'apply:done', 'preview:active', 'preview:done'])
    const text = events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
    assert.match(text, /I built "Rongin Sari Ghor"/)
    const done = events.at(-1) as { turn: { kind: string; canRestore: boolean; text: string }; credits: { builds: { used: number } } }
    assert.equal(done.turn.kind, 'build')
    assert.equal(done.turn.text, text, 'the streamed reply is the stored reply')
    assert.equal(done.credits.builds.used, 1, 'one AI build counted')
    assert.equal(calls, 1)

    const live = await themeService.getLive(v.shop_id, db)
    assert.equal(live?.published?.settings.color_primary, '#aa3355', 'published at once')
    const s = await builder.state(v.shop_id)
    assert.equal(s.managed, true)
    assert.equal(s.turns.length, 2)
    assert.equal(s.unpublished, false)
    assert.equal(s.themeCopyId, live!.id)
  })

  test('on a paid plan a follow-up edits the draft only; Publish puts it live; undo and restore move between versions', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    await life.activate(v.shop_id, { plan: 'store' })
    reply = () => answer(JSON.stringify(spec({ palette: { primary: '#118844', background: '#FFFFFF', text: '#111111' } })))
    const events = await run(v.shop_id, 'make the header green')
    const done = events.at(-1) as { type: string; turn: { kind: string; id: string }; credits: { edits: { used: number } } }
    assert.equal(done.type, 'done')
    assert.equal(done.turn.kind, 'edit')
    assert.equal(done.credits.edits.used, 1, 'counted as an AI edit')
    assert.ok(prompts.at(-1)!.includes('make the header green'), 'the change goes to the AI')
    assert.ok(prompts.at(-1)!.includes('I sell handwoven jamdani saris'), 'with the original description')

    const live = await themeService.getLive(v.shop_id, db)
    const copy = await themeService.get(v.shop_id, live!.id, db)
    assert.equal(copy!.draft!.settings.color_primary, '#118844', 'the draft has the change')
    assert.equal(copy!.published!.settings.color_primary, '#aa3355', 'buyers still see the published site')
    assert.equal((await builder.state(v.shop_id)).unpublished, true)

    // Undo: back to before the edit (and that is a step of its own)
    const undone = await builder.undo(v.shop_id, null)
    assert.ok(undone?.canRestore)
    assert.equal((await themeService.get(v.shop_id, live!.id, db))!.draft!.settings.color_primary, '#aa3355')
    // Restore the edit's version again
    await builder.restore(v.shop_id, done.turn.id, 'after', null)
    assert.equal((await themeService.get(v.shop_id, live!.id, db))!.draft!.settings.color_primary, '#118844')

    const pub = await builder.publish(v.shop_id)
    assert.equal(pub.published, true)
    const after = await themeService.get(v.shop_id, live!.id, db)
    assert.equal(after!.published!.settings.color_primary, '#118844', 'published')
    assert.equal((await builder.state(v.shop_id)).unpublished, false)
  })

  test('an unpaid site is a public preview: edits show on the link at once, Publish needs a plan, days left are reported', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    reply = () => answer(JSON.stringify(spec({ palette: { primary: '#118844', background: '#FFFFFF', text: '#111111' } })))
    await run(v.shop_id, 'make the header green')
    const live = await themeService.getLive(v.shop_id, db)
    const copy = await themeService.get(v.shop_id, live!.id, db)
    assert.equal(copy!.published!.settings.color_primary, '#118844', 'the preview link shows the edit at once')
    const s = await builder.state(v.shop_id)
    assert.equal(s.unpublished, false)
    assert.equal(s.site.status, 'trial')
    assert.equal(s.site.published, false)
    assert.ok(s.site.daysLeft !== null && s.site.daysLeft >= 1, 'days left shown')
    assert.match(s.site.checkoutUrl, /\/client\/sites\/\d+\/go-live$/)
    const pub = await builder.publish(v.shop_id)
    assert.equal(pub.published, false)
    assert.equal((pub as { reason: string }).reason, 'subscription_required')
    await life.activate(v.shop_id, { plan: 'store' })
    assert.equal((await builder.publish(v.shop_id)).published, true)
    const paid = await builder.state(v.shop_id)
    assert.equal(paid.site.published, true)
    assert.equal(paid.site.daysLeft, null)
  })

  test('an ending preview warns two days before and an extension from the subscription flow clears it', async () => {
    const v = await preview()
    const { softochainShops } = await import('../src/softochain.schema')
    await db.update(softochainShops).set({ trialEndsAt: new Date(Date.now() + 36 * 3600_000) }).where(eq(softochainShops.shopId, v.shop_id))
    const s = await builder.state(v.shop_id)
    assert.equal(s.site.expiringSoon, true)
    assert.equal(s.site.daysLeft, 2)
    await life.extendPreview(v.shop_id, 168)
    assert.equal((await builder.state(v.shop_id)).site.expiringSoon, false)
  })

  test('a new site gets a working preview at once: the theme is read from the next address when the first is not up', async () => {
    const { fetchThemes } = await import('../src/site-build')
    const { createServer } = await import('node:http')
    const server = createServer((req, res) => {
      if (req.url === '/shopnex/theme.json') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(raw))
      } else {
        res.statusCode = 404
        res.end()
      }
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const saved = { a: process.env.SITE_BUILD_STOREFRONT_URL, b: process.env.STOREFRONT_URL }
    process.env.SITE_BUILD_STOREFRONT_URL = 'http://127.0.0.1:1' // nothing listens: the shop's own address is down too
    process.env.STOREFRONT_URL = `http://127.0.0.1:${port}`
    try {
      const v = await preview()
      const row = (await db.select().from((await import('@shopnex/core/schema')).shops).where(eq((await import('@shopnex/core/schema')).shops.id, v.shop_id)))[0]!
      const themes = await fetchThemes(row)
      assert.ok(themes.length >= 1, 'the theme came from the working address')
      const ready = await builder.previewReady(row)
      assert.equal(ready, true)
    } finally {
      server.close()
      for (const [k, val] of [['SITE_BUILD_STOREFRONT_URL', saved.a], ['STOREFRONT_URL', saved.b]] as const) {
        if (val === undefined) delete process.env[k]
        else process.env[k] = val
      }
    }
  })

  test('after the A4 job built the preview, the first chat message is an edit, not a second build', async () => {
    const v = await preview()
    assert.equal((await siteBuild.runSiteBuild(v.shop_id)).status, 'succeeded')
    const events = await run(v.shop_id, 'add a pricing section')
    assert.equal((events.at(-1) as { turn: { kind: string } }).turn.kind, 'edit')
  })

  test('an AI failure changes nothing and ends with an error event; the failed answer is kept in the chat', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const live = await themeService.getLive(v.shop_id, db)
    const before = (await themeService.get(v.shop_id, live!.id, db))!.draft
    reply = () => answer('not json at all')
    const events = await run(v.shop_id, 'make it blue')
    const last = events.at(-1) as { type: string; code: string; message: string }
    assert.equal(last.type, 'error')
    assert.equal(last.code, 'ai')
    assert.match(last.message, /Nothing on your site changed/)
    assert.deepEqual((await themeService.get(v.shop_id, live!.id, db))!.draft, before)
    const rows = await db.select().from(softochainBuilderTurns).where(eq(softochainBuilderTurns.shopId, v.shop_id))
    assert.equal(rows.filter((r) => r.status === 'failed').length, 1)
  })

  test('a used-up daily AI edit quota answers with a limit error and does not call the AI', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const { ai_edits_limit } = await life.usage(v.shop_id, 1)
    for (let i = 0; i < (ai_edits_limit ?? 0); i++) await life.recordAi(v.shop_id, 'edit')
    const before = calls
    const events = await run(v.shop_id, 'make it blue')
    const last = events.at(-1) as { type: string; code: string; credits: { edits: { used: number; limit: number } } }
    assert.equal(last.type, 'error')
    assert.equal(last.code, 'limit')
    assert.equal(calls, before, 'no AI call')
    assert.equal(last.credits.edits.used, last.credits.edits.limit)
  })

  test('attachments: the logo lands in the theme logo setting on the first build', async () => {
    const v = await preview()
    const logoUrl = 'https://aisitebuilder.softochain.com/files/logo.png'
    const events = await run(v.shop_id, 'A sari shop with my logo', [{ url: logoUrl, kind: 'logo' }])
    assert.equal(events.at(-1)!.type, 'done')
    const live = await themeService.getLive(v.shop_id, db)
    const settings = live!.published!.settings as Record<string, unknown>
    const logoKey = Object.keys(settings).find((k) => /logo/i.test(k) && !/width|size|height|position/i.test(k))
    if (logoKey) assert.equal(settings[logoKey], logoUrl)
    const s = await builder.state(v.shop_id)
    assert.deepEqual(s.turns[0]!.attachments, [logoUrl])
  })

  test('pure logo edit applies directly without calling AI, publishes preview, and supports undo', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const live = await themeService.getLive(v.shop_id, db)
    const beforeLogo = (await themeService.get(v.shop_id, live!.id, db))!.published!.settings.logo ?? ''
    const callsBefore = calls
    const logoUrl = 'https://aisitebuilder.softochain.com/api/files/my-logo.jpg'
    const events = await run(v.shop_id, 'ei logo add koro', [{ url: logoUrl, kind: 'logo' }])
    assert.equal(calls, callsBefore, 'AI must not be called for a logo-only request')
    const last = events.at(-1) as { type: string; turn: { kind: string; text: string; canRestore: boolean } }
    assert.equal(last.type, 'done')
    assert.equal(last.turn.kind, 'edit')
    assert.equal(last.turn.canRestore, true)
    assert.match(last.turn.text, /Logo added to your site/)
    assert.equal((await themeService.get(v.shop_id, live!.id, db))!.published!.settings.logo, logoUrl)

    const undone = await builder.undo(v.shop_id, null)
    assert.ok(undone)
    assert.equal((await themeService.get(v.shop_id, live!.id, db))!.draft!.settings.logo ?? '', beforeLogo)
  })

  test('edit caps current.sections sent to AI at 12', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const live = await themeService.getLive(v.shop_id, db)
    const copy = await themeService.get(v.shop_id, live!.id, db)
    const doc = structuredClone(copy!.draft ?? copy!.published!) as { pages: { home: { sections: unknown[] } } }
    const section = doc.pages.home.sections.find((s) => (s as { type: string }).type === 'lib-faq')!
    doc.pages.home.sections = Array.from({ length: 15 }, (_, i) => ({ ...(section as object), id: `s-extra-${i}` }))
    await themeService.saveDraft(v.shop_id, live!.id, doc as never, db)
    const events = await run(v.shop_id, 'make the header blue')
    assert.equal(events.at(-1)!.type, 'done', 'AI schema validation must pass with >12 sections in DB')
  })

  test('a shop SoftoChain does not manage gets managed:false and an unavailable error', async () => {
    const s = await builder.state('no-such-shop')
    assert.equal(s.managed, false)
    const events: { type: string; code?: string }[] = []
    for await (const e of builder.chat('no-such-shop', null, { message: 'hi' })) events.push(e as never)
    assert.deepEqual(events.map((e) => [e.type, e.code]), [['error', 'unavailable']])
  })

  test('inlineEdit replaces text in block/section/global settings without calling AI, supports undo, and rejects unknown text', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const live = await themeService.getLive(v.shop_id, db)
    const copy = await themeService.get(v.shop_id, live!.id, db)
    const doc = structuredClone(copy!.draft ?? copy!.published!) as {
      settings: Record<string, unknown>
      pages: { home: { sections: Array<{ id: string; type: string; settings: Record<string, unknown>; blocks?: Array<{ id: string; type: string; settings: Record<string, unknown> }> }> } }
    }
    doc.settings.brand_tagline = 'Global Brand Tag'
    doc.pages.home.sections.push({
      id: 's-inline',
      type: 'lib-faq',
      settings: { heading: 'Original Section Heading' },
      blocks: [{ id: 'b-inline', type: 'item', settings: { question: 'Original Block Question' } }],
    })
    await themeService.saveDraft(v.shop_id, live!.id, doc as never, db)

    const s = await builder.state(v.shop_id)
    assert.equal(s.language, 'en')
    assert.ok(s.sections.some((sec) => sec.id === 's-inline'))

    const callsBefore = calls
    const blockOut = await builder.inlineEdit(v.shop_id, null, {
      sectionId: 's-inline',
      blockId: 'b-inline',
      originalText: 'Original Block Question',
      newText: 'Updated Block Question',
    })
    assert.equal(blockOut.ok, true)
    assert.equal(blockOut.matched, true)
    assert.equal(calls, callsBefore, 'inline edit must not call AI')
    if (blockOut.ok) assert.equal(blockOut.turn.canRestore, true)

    const sectionOut = await builder.inlineEdit(v.shop_id, null, {
      sectionId: 's-inline',
      originalText: 'Original Section Heading',
      newText: 'Updated Section Heading',
    })
    assert.equal(sectionOut.ok, true)

    const globalOut = await builder.inlineEdit(v.shop_id, null, {
      sectionId: 's-inline',
      originalText: 'Global Brand Tag',
      newText: 'New Brand Tag',
    })
    assert.equal(globalOut.ok, true)

    const missOut = await builder.inlineEdit(v.shop_id, null, {
      sectionId: 's-inline',
      originalText: 'Computed untranslatable label',
      newText: 'Nope',
    })
    assert.deepEqual(missOut, { ok: false, matched: false })

    const updated = (await themeService.get(v.shop_id, live!.id, db))!.draft as typeof doc
    assert.equal(updated.settings.brand_tagline, 'New Brand Tag')
    const sec = updated.pages.home.sections.find((x) => x.id === 's-inline')!
    assert.equal(sec.settings.heading, 'Updated Section Heading')
    assert.equal(sec.blocks![0]!.settings.question, 'Updated Block Question')

    // Undo reverts the latest inline edit
    const undone = await builder.undo(v.shop_id, null)
    assert.ok(undone)
    const afterUndo = (await themeService.get(v.shop_id, live!.id, db))!.draft as typeof doc
    assert.equal(afterUndo.settings.brand_tagline, 'Global Brand Tag')
  })

  test('chat with target scopes the AI prompt and displays @label on the user turn', async () => {
    const v = await preview()
    await run(v.shop_id, 'A sari shop')
    const s = await builder.state(v.shop_id)
    const targetSec = s.sections[0]!
    const promptCountBefore = prompts.length
    const events: Array<{ type: string; turn?: { text: string } }> = []
    for await (const e of builder.chat(v.shop_id, null, {
      message: 'make it brighter',
      target: { sectionId: targetSec.id },
    })) {
      events.push(e as never)
    }
    assert.equal(events.at(-1)!.type, 'done')
    const userTurn = events.find((e) => e.type === 'turn')!.turn!
    assert.equal(userTurn.text, `@${targetSec.name} make it brighter`)
    const lastPrompt = prompts.slice(promptCountBefore).join('\n').replace(/\\"/g, '"')
    assert.match(lastPrompt, new RegExp(`Edit only the "${targetSec.name}" section \\(id: ${targetSec.id}\\)`))
  })
})
