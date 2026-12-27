// Tests for the AI site builder's UI language toggle helpers, BN <-> EN site translation flow,
// and Groq Whisper voice transcription validation, key rotation, and error handling.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import {
  UI_LANG_COOKIE,
  appendTranscript,
  buildTranslatePrompt,
  formatDuration,
  formatUiLangCookie,
  normalizeClientAudioMime,
  parseUiLang,
  pickRecordingMime,
  readUiLangCookie,
  resolveInitialUiLang,
} from '../../../apps/admin-ui/src/screens/builder/chat-model'

const { db } = fx
const { shopLifecycle: life, siteBuild, builderService: builder } = await import('../src')
const { PlatformAi, setPlatformAi } = await import('@shopnex/ai')
const { DEFAULT_TIMING } = await import('../../ai/src/platform/pool')
const { parseThemeManifest, withSectionLibrary } = await import('@shopnex/storefront-sdk/theme')
const { themeService } = await import('@shopnex/theme')

const raw = JSON.parse(readFileSync(new URL('../../../templates/storefront/themes/ks-bootshop/theme.json', import.meta.url), 'utf8'))
const parsed = parseThemeManifest(raw)
if (!parsed.success) throw new Error('ks-bootshop theme.json does not parse')
const THEME = withSectionLibrary(parsed.themes[0]!)

const WEBM_BYTES = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00])
const OGG_BYTES = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])
const MP3_ID3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
const MP3_SYNC_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
const WAV_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45])

const spec = (over: Record<string, unknown> = {}) => ({
  siteName: 'Dhaka Crafts',
  tagline: 'Handmade goods',
  palette: { primary: '#0f766e', background: '#ffffff', text: '#111111' },
  fonts: { heading: 'Playfair Display', body: 'Lato' },
  sections: [
    { type: 'lib-hero', name: 'Hero', settings: [{ id: 'heading', value: 'Handmade Crafts in Dhaka' }], blocks: [] },
    { type: 'lib-faq', name: 'FAQ', settings: [{ id: 'heading', value: 'Common Questions' }], blocks: [] },
  ],
  about: { title: 'About us', paragraphs: ['We craft goods with care.'] },
  products: [],
  menu: { home: 'Home', shop: 'Shop', about: 'About' },
  footerText: '© Dhaka Crafts',
  seo: { title: 'Dhaka Crafts', description: 'Handmade goods online' },
  ...over,
})

const aiAnswer = (text: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
      modelVersion: 'gemini-test',
    }),
    { status: 200 },
  )

let aiPrompts: string[] = []
let aiReply: () => Response

function setAiConfig(over: { gemini?: string[]; groq?: string[]; disabled?: boolean } = {}) {
  setPlatformAi(
    new PlatformAi(
      {
        keys: { gemini: over.gemini ?? ['g-test-key'], groq: over.groq ?? ['groq-test-key-1', 'groq-test-key-2'] },
        models: { gemini: 'gemini-test', groq: 'groq-test' },
        disabled: over.disabled ?? false,
        dailyRequestCap: null,
        dailyTokenCap: null,
        monthlyTokenCap: null,
        timing: DEFAULT_TIMING,
      },
      async (_url: unknown, init?: { body?: unknown }) => {
        aiPrompts.push(String(init?.body ?? ''))
        return aiReply()
      },
    ),
  )
}

before(async () => {
  await fx.prepareDatabase()
})

beforeEach(async () => {
  await fx.cleanup()
  aiPrompts = []
  aiReply = () => aiAnswer(JSON.stringify(spec()))
  builder.setStreamDelay(0)
  builder.resetWhisperPool()
  builder.setTranscribeFetch(null)
  setAiConfig()
  siteBuild.setThemeSource(async () => [THEME])
})

afterEach(() => {
  builder.setTranscribeFetch(null)
  builder.resetWhisperPool()
  setPlatformAi(null)
  siteBuild.setThemeSource(null)
})

after(fx.cleanup)

describe('UI language, translate prompt, and voice client helpers', () => {
  test('UI language defaults to en and validates query param / cookie safely', () => {
    assert.equal(parseUiLang('en'), 'en')
    assert.equal(parseUiLang('bn'), 'bn')
    assert.equal(parseUiLang('fr'), null)
    assert.equal(parseUiLang(null), null)
    assert.equal(readUiLangCookie(undefined), 'en')
    assert.equal(readUiLangCookie(`other=1; ${UI_LANG_COOKIE}=bn`), 'bn')
    assert.equal(readUiLangCookie(`${UI_LANG_COOKIE}=invalid`), 'en')
    assert.equal(resolveInitialUiLang('?lang=bn', `${UI_LANG_COOKIE}=en`), 'bn')
    assert.equal(resolveInitialUiLang('?lang=bad', `${UI_LANG_COOKIE}=bn`), 'bn')
    assert.equal(resolveInitialUiLang('', ''), 'en')
    const httpsCookie = formatUiLangCookie('bn', true)
    assert.match(httpsCookie, /^sc_builder_lang=bn; Path=\/admin\/builder; Max-Age=31536000; SameSite=Strict; Secure$/)
    const httpCookie = formatUiLangCookie('en', false)
    assert.doesNotMatch(httpCookie, /Secure/)
  })

  test('buildTranslatePrompt clearly scopes BN and EN translation while preserving layout and media', () => {
    const toBn = buildTranslatePrompt('bn')
    const toEn = buildTranslatePrompt('en')
    assert.match(toBn, /Bangla/)
    assert.match(toBn, /images, logo/)
    assert.match(toEn, /English/)
    assert.match(toEn, /images, logo/)
  })

  test('appendTranscript inserts without overflowing maxLen and preserves existing draft text', () => {
    assert.equal(appendTranscript('', '  make header green  '), 'make header green')
    assert.equal(appendTranscript('Hero section:', 'make it blue'), 'Hero section: make it blue')
    assert.equal(appendTranscript('a'.repeat(1995), '1234567890', 2000).length, 2000)
    assert.equal(appendTranscript('hello', '   '), 'hello')
  })

  test('normalizeClientAudioMime, pickRecordingMime, and formatDuration behave strictly', () => {
    assert.deepEqual(normalizeClientAudioMime('audio/webm;codecs=opus'), { mime: 'audio/webm', ext: 'webm' })
    assert.equal(normalizeClientAudioMime('audio/flac'), null)
    assert.equal(pickRecordingMime((m) => m === 'audio/ogg;codecs=opus'), 'audio/ogg;codecs=opus')
    assert.equal(pickRecordingMime(() => false), '')
    assert.equal(formatDuration(0), '0:00')
    assert.equal(formatDuration(25), '0:25')
    assert.equal(formatDuration(7.9), '0:07')
  })
})

describe('translate site helpers and flow', () => {
  test('detectDocLanguage detects Bangla and English copy while ignoring URLs and colors', () => {
    assert.equal(
      builder.detectDocLanguage({
        settings: { color_primary: '#112233' },
        pages: { home: { sections: [{ id: 'h1', type: 'lib-hero', settings: { heading: 'হাতে বোনা জামদানি শাড়ি', link: '/collections/all' } }] } },
      } as never),
      'bn',
    )
    assert.equal(
      builder.detectDocLanguage({
        settings: {},
        pages: { home: { sections: [{ id: 'h1', type: 'lib-hero', settings: { heading: 'Fresh Coffee in Dhaka', image: 'https://example.com/a.webp' } }] } },
      } as never),
      'en',
    )
    assert.equal(builder.detectDocLanguage(null, 'en'), 'en')
  })

  test('requestedTranslateLanguage detects explicit translate commands only', () => {
    assert.equal(builder.requestedTranslateLanguage(buildTranslatePrompt('bn')), 'bn')
    assert.equal(builder.requestedTranslateLanguage(buildTranslatePrompt('en')), 'en')
    assert.equal(builder.requestedTranslateLanguage('পুরো সাইট বাংলায় অনুবাদ করো'), 'bn')
    assert.equal(builder.requestedTranslateLanguage('পুরো সাইট ইংরেজিতে অনুবাদ করো'), 'en')
    assert.equal(builder.requestedTranslateLanguage('make the header green'), null)
    assert.equal(builder.requestedTranslateLanguage('add a button that says translate to Bangla'), null)
  })

  test('translate edit switches AI output language, preserves images/logo/section IDs, and supports undo', async () => {
    const v = await life.createPreview({ project_no: 98101, kind: 'store', name: 'Dhaka Crafts', prompt: 'Handmade crafts in Dhaka' })
    const logoUrl = 'https://aisitebuilder.softochain.com/files/brand-logo.webp'
    const heroImg = 'https://aisitebuilder.softochain.com/files/hero.webp'
    for await (const _ of builder.chat(v.shop_id, null, { message: 'Handmade crafts store', attachments: [{ url: logoUrl, kind: 'logo' }] })) {
      // build initial site
    }
    const live = await themeService.getLive(v.shop_id, db)
    const copy = await themeService.get(v.shop_id, live!.id, db)
    const doc = structuredClone(copy!.draft ?? copy!.published!) as {
      settings: Record<string, unknown>
      pages: { home: { sections: Array<{ id: string; type: string; settings: Record<string, unknown> }> } }
    }
    const hero = doc.pages.home.sections.find((s) => s.type === 'lib-hero')!
    const heroId = hero.id
    hero.settings.image = heroImg
    await themeService.saveDraft(v.shop_id, live!.id, doc as never, db)

    const initialState = await builder.state(v.shop_id)
    assert.equal(initialState.contentLanguage, 'en')
    assert.equal(initialState.voiceAvailable, true)

    aiReply = () =>
      aiAnswer(
        JSON.stringify(
          spec({
            siteName: 'ঢাকা ক্রাফটস',
            tagline: 'হাতে তৈরি পণ্য',
            sections: [
              {
                type: 'lib-hero',
                name: 'Hero',
                settings: [
                  { id: 'heading', value: 'ঢাকার হাতে তৈরি পণ্য' },
                  { id: 'text', value: 'প্রতি সপ্তাহে নতুন সংগ্রহ।' },
                  { id: 'button_label', value: 'এখনই কিনুন' },
                ],
                blocks: [],
              },
              { type: 'lib-faq', name: 'FAQ', settings: [{ id: 'heading', value: 'সাধারণ প্রশ্ন' }], blocks: [] },
            ],
          }),
        ),
      )

    const beforePrompts = aiPrompts.length
    const events: Array<{ type: string }> = []
    for await (const e of builder.chat(v.shop_id, null, { message: buildTranslatePrompt('bn') })) events.push(e as never)
    assert.equal(events.at(-1)!.type, 'done')
    const sentPrompt = aiPrompts.slice(beforePrompts).join('\n')
    assert.match(sentPrompt, /Bangla \(বাংলা, in Bengali script\)/)

    const afterCopy = await themeService.get(v.shop_id, live!.id, db)
    const afterDoc = (afterCopy!.draft ?? afterCopy!.published!) as typeof doc
    const afterHero = afterDoc.pages.home.sections.find((s) => s.type === 'lib-hero')!
    assert.equal(afterHero.id, heroId, 'section id preserved')
    assert.equal(afterHero.settings.image, heroImg, 'non-writable image slot preserved')
    if (doc.settings.logo !== undefined) assert.equal(afterDoc.settings.logo, logoUrl, 'logo preserved')
    assert.equal(afterHero.settings.heading, 'ঢাকার হাতে তৈরি পণ্য')
    assert.equal((await builder.state(v.shop_id)).contentLanguage, 'bn')

    const undone = await builder.undo(v.shop_id, null)
    assert.ok(undone)
    assert.equal((await builder.state(v.shop_id)).contentLanguage, 'en')
  })
})

describe('Groq Whisper voice transcription', () => {
  test('MIME allowlist and magic-byte verification reject spoofed uploads', () => {
    assert.deepEqual(builder.normalizeAudioMime('audio/webm;codecs=opus'), { mime: 'audio/webm', ext: 'webm' })
    assert.deepEqual(builder.normalizeAudioMime('audio/ogg'), { mime: 'audio/ogg', ext: 'ogg' })
    assert.deepEqual(builder.normalizeAudioMime('audio/mp4'), { mime: 'audio/mp4', ext: 'mp4' })
    assert.deepEqual(builder.normalizeAudioMime('audio/mpeg'), { mime: 'audio/mpeg', ext: 'mp3' })
    assert.deepEqual(builder.normalizeAudioMime('audio/wav'), { mime: 'audio/wav', ext: 'wav' })
    assert.equal(builder.normalizeAudioMime('audio/x-evil'), null)
    assert.equal(builder.normalizeAudioMime('text/html'), null)

    assert.equal(builder.matchesAudioMagic(WEBM_BYTES, 'audio/webm'), true)
    assert.equal(builder.matchesAudioMagic(OGG_BYTES, 'audio/ogg'), true)
    assert.equal(builder.matchesAudioMagic(MP4_BYTES, 'audio/mp4'), true)
    assert.equal(builder.matchesAudioMagic(MP3_ID3_BYTES, 'audio/mpeg'), true)
    assert.equal(builder.matchesAudioMagic(MP3_SYNC_BYTES, 'audio/mpeg'), true)
    assert.equal(builder.matchesAudioMagic(WAV_BYTES, 'audio/wav'), true)
    assert.equal(builder.matchesAudioMagic(new TextEncoder().encode('<html>bad</html>'), 'audio/webm'), false)
    assert.equal(builder.matchesAudioMagic(OGG_BYTES, 'audio/webm'), false)
  })

  test('rejects invalid MIME, empty audio, oversized audio, spoofed bytes, and missing Groq keys', async () => {
    await assert.rejects(
      () => builder.transcribeAudio(WEBM_BYTES, 'text/plain'),
      (err: { code?: string }) => err.code === 'INVALID_AUDIO',
    )
    await assert.rejects(
      () => builder.transcribeAudio(new Uint8Array(), 'audio/webm'),
      (err: { code?: string }) => err.code === 'INVALID_AUDIO',
    )
    const big = new Uint8Array(builder.MAX_AUDIO_BYTES + 1)
    big.set(WEBM_BYTES)
    await assert.rejects(
      () => builder.transcribeAudio(big, 'audio/webm'),
      (err: { code?: string }) => err.code === 'TOO_LARGE',
    )
    await assert.rejects(
      () => builder.transcribeAudio(new TextEncoder().encode('<script>alert(1)</script>'), 'audio/webm'),
      (err: { code?: string }) => err.code === 'INVALID_AUDIO',
    )

    setAiConfig({ groq: [] })
    assert.equal(builder.voiceConfigured(), false)
    await assert.rejects(
      () => builder.transcribeAudio(WEBM_BYTES, 'audio/webm'),
      (err: { code?: string }) => err.code === 'NOT_CONFIGURED',
    )

    setAiConfig({ groq: ['groq-test-key-1'], disabled: true })
    assert.equal(builder.voiceConfigured(), false)
    await assert.rejects(
      () => builder.transcribeAudio(WEBM_BYTES, 'audio/webm'),
      (err: { code?: string }) => err.code === 'NOT_CONFIGURED',
    )
  })

  test('calls Groq Whisper whisper-large-v3-turbo with auto-detect, redirect:error, and trims/caps output', async () => {
    let seenUrl = ''
    let seenAuth = ''
    let seenRedirect: RequestRedirect | undefined
    let seenModel = ''
    let seenLang: FormDataEntryValue | null = 'not-checked'
    let seenFilename = ''

    builder.setTranscribeFetch(async (url, init) => {
      seenUrl = url
      seenAuth = new Headers(init.headers).get('authorization') ?? ''
      seenRedirect = init.redirect
      const form = init.body as FormData
      seenModel = String(form.get('model'))
      seenLang = form.get('language')
      seenFilename = (form.get('file') as File).name
      return new Response(JSON.stringify({ text: `  ${'x'.repeat(2100)}  ` }), { status: 200 })
    })

    const out = await builder.transcribeAudio(WEBM_BYTES, 'audio/webm;codecs=opus', { shopId: 'shop-1' })
    assert.equal(seenUrl, 'https://api.groq.com/openai/v1/audio/transcriptions')
    assert.equal(seenAuth, 'Bearer groq-test-key-1')
    assert.equal(seenRedirect, 'error')
    assert.equal(seenModel, 'whisper-large-v3-turbo')
    assert.equal(seenLang, null, 'language omitted by default for BN/EN auto-detection')
    assert.equal(seenFilename, 'audio.webm')
    assert.equal(out.text.length, 2000)
  })

  test('rotates across Groq keys on 429/500 and never leaks key text on failure', async () => {
    const auths: string[] = []
    builder.setTranscribeFetch(async (_url, init) => {
      const auth = new Headers(init.headers).get('authorization') ?? ''
      auths.push(auth)
      if (auths.length === 1) return new Response('rate limit', { status: 429, headers: { 'retry-after': '1' } })
      return new Response(JSON.stringify({ text: 'হেডার সবুজ করো' }), { status: 200 })
    })
    const ok = await builder.transcribeAudio(OGG_BYTES, 'audio/ogg')
    assert.equal(ok.text, 'হেডার সবুজ করো')
    assert.deepEqual(auths, ['Bearer groq-test-key-1', 'Bearer groq-test-key-2'])

    builder.resetWhisperPool()
    builder.setTranscribeFetch(async () => new Response('too many', { status: 429 }))
    await assert.rejects(
      () => builder.transcribeAudio(WAV_BYTES, 'audio/wav'),
      (err: { code?: string; message?: string }) =>
        err.code === 'RATE_LIMITED' && !String(err.message).includes('groq-test-key'),
    )

    let calls = 0
    builder.resetWhisperPool()
    builder.setTranscribeFetch(async () => {
      calls++
      return new Response('bad audio', { status: 400 })
    })
    await assert.rejects(
      () => builder.transcribeAudio(MP4_BYTES, 'audio/mp4'),
      (err: { code?: string }) => err.code === 'INVALID_AUDIO',
    )
    assert.equal(calls, 1, '400 stops rotation immediately')
  })
})
