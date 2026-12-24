// The chat builder: the customer describes the site in a Lovable/ChatGPT-style chat and each message changes it. The first
// message builds the site (the same AI `site.build` capability, safety checks and quota as the A4 job, applied with
// applySpec so the preview is published at once); every later message is an edit: the whole brief (the original
// description plus every change asked for so far, the latest winning) goes to the AI again and the answer is written to
// the live theme copy's DRAFT, so the storefront keeps the published site until the customer presses Publish.
//
// Each message and answer is a row in softochain_builder_turns; an answer keeps the draft before and after it, so any
// step can be restored (undo and version history). Restoring is itself a step, so it can be undone too.
//
// Quota: a build counts against the plan's daily AI builds, an edit against its daily AI edits (the ai.meter hook throws
// LIMIT_REACHED at the cap). When the AI can't answer nothing is changed and the customer is told why; unlike the A4 job
// there is no template fallback, because the customer is watching and can simply try again.
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import { aiService } from '@shopnex/ai'
import { shops, type Shop } from '@shopnex/core/schema'
import { db } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { purgeStorefrontNow } from '@shopnex/rpc'
import { generatableSections, type ThemeDefinition } from '@shopnex/storefront-sdk/theme'
import { themeService, type StoredThemeDocument } from '@shopnex/theme'
import { withStorefrontUrl } from '@shopnex/tenancy'
import { featureView } from './features'
import { billingUrl } from './config'
import { effectiveStatus, usage } from './lifecycle'
import { applySpec, buildView, currentSite, fontOptions, keepUntouched, siteLanguage, themeDocument, themeSourceUrls, themesFor, type Lang, type SiteBuildView, type SiteSpec } from './site-build'
import { softochainBuilderTurns, softochainShops, type ShopCategory, type SoftochainBuilderTurn, type SoftochainShop } from './softochain.schema'

const log = createLogger('softochain')

export const MAX_MESSAGE = 2000
export const MAX_ATTACHMENTS = 4
const MAX_BRIEF = 2000
const TURNS_SHOWN = 100

export type Attachment = { url: string; kind: 'logo' | 'image' }
export type Credits = {
  builds: { used: number; limit: number | null }
  edits: { used: number; limit: number | null }
}
export type TurnView = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: 'ok' | 'failed'
  kind: 'build' | 'edit' | null
  attachments: string[]
  createdAt: string
  /** An answer that changed the site: its "after" can be restored */
  canRestore: boolean
}
export type BuilderState = {
  /** false: a shop SoftoChain does not manage (self-hosted); the builder is not offered */
  managed: boolean
  shopName: string
  language: Lang
  category: ShopCategory | null
  ecommerce: boolean
  storefrontUrl: string | null
  /** The theme copy the builder writes to (the live one); null before the first build */
  themeCopyId: string | null
  /** The sections of the site, by name: what a click in the preview can point at (see `sectionLabels`) */
  sections: SectionLabel[]
  /** The A4 job that runs when a preview is created */
  build: SiteBuildView
  /** The description the site was ordered with (the public builder page's prompt); shown as the first message */
  prompt: string | null
  credits: Credits
  /** The draft differs from what the storefront shows */
  unpublished: boolean
  /** Where the site stands: a public preview until the customer subscribes and publishes */
  site: SiteStanding
  turns: TurnView[]
}

export type SectionLabel = { id: string; name: string; addable: boolean }

const prettyType = (type: string) => {
  const words = type.replace(/^lib-/, '').replace(/[-_]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : type
}

/**
 * What the preview can name for the owner: every section of the document, the home page and the shared header/footer
 * first, by its type's name ("Hero split"); a name used twice gets a number. Nothing can be added around them from the
 * chat, so none is `addable`.
 */
export function sectionLabels(doc: StoredThemeDocument | null | undefined): SectionLabel[] {
  const pages = doc?.pages ?? {}
  const keys = ['home', 'static', ...Object.keys(pages).filter((k) => k !== 'home' && k !== 'static')]
  const seen = new Set<string>()
  const found: { id: string; name: string }[] = []
  for (const key of keys) {
    for (const s of pages[key]?.sections ?? []) {
      if (seen.has(s.id) || found.length >= 200) continue
      seen.add(s.id)
      found.push({ id: s.id, name: prettyType(s.type) })
    }
  }
  const total = new Map<string, number>()
  for (const f of found) total.set(f.name, (total.get(f.name) ?? 0) + 1)
  const index = new Map<string, number>()
  return found.map((f) => {
    if ((total.get(f.name) ?? 0) < 2) return { id: f.id, name: f.name, addable: false }
    const n = (index.get(f.name) ?? 0) + 1
    index.set(f.name, n)
    return { id: f.id, name: `${f.name} ${n}`, addable: false }
  })
}

export type SiteStanding = {
  status: 'trial' | 'active' | 'suspended' | 'expired' | 'deleted'
  /** Paid plan, or null while it is only a preview */
  plan: string | null
  /** Live on a paid plan: the admin dashboard is open */
  published: boolean
  /** The shareable public preview (noindex, marked as a preview); null before the shop has an address */
  previewUrl: string | null
  /** The preview address answers with a theme, so the iframe can show it */
  previewReady: boolean
  previewEndsAt: string | null
  /** Whole days left (rounded up); 0 on the last day, null when it is not a preview */
  daysLeft: number | null
  /** 2 days or fewer: show the warning */
  expiringSoon: boolean
  /** Where to pick a plan and pay; publishing needs an active plan */
  checkoutUrl: string
}

const DAY = 86_400_000
/** Whether the shop's preview address serves a theme right now (a new shop's wildcard address may take a moment) */
export async function previewReady(shop: Shop): Promise<boolean> {
  for (const base of await themeSourceUrls(shop)) {
    try {
      const res = await fetch(new URL('/shopnex/theme.json', base), { cache: 'no-store', signal: AbortSignal.timeout(4000) })
      if (res.ok) return true
    } catch {
      // try the next address
    }
  }
  return false
}

export function standing(shop: Shop, sc: SoftochainShop, storefrontUrl: string | null, ready: boolean, now = new Date()): SiteStanding {
  const status = effectiveStatus(sc, now)
  const preview = status === 'trial' || status === 'expired'
  const ends = sc.trialEndsAt
  const left = preview && ends ? Math.max(0, Math.ceil((ends.getTime() - now.getTime()) / DAY)) : null
  return {
    status,
    plan: sc.plan && sc.plan !== 'none' ? sc.plan : null,
    published: status === 'active',
    previewUrl: storefrontUrl,
    previewReady: ready,
    previewEndsAt: preview && ends ? ends.toISOString() : null,
    daysLeft: left,
    expiringSoon: status === 'trial' && left !== null && left <= 2,
    // the billing SPA's go-live page adds the plan to the cart with sites_project_id (docs/softochain/contracts/sites-client-api.md)
    checkoutUrl: sc.projectNo != null ? `${billingUrl()}/client/sites/${sc.projectNo}/go-live` : billingUrl(),
  }
}

export const STEPS = ['read', 'design', 'apply', 'preview'] as const
export type Step = (typeof STEPS)[number]
export type BuilderEvent =
  | { type: 'turn'; turn: TurnView }
  | { type: 'step'; step: Step; state: 'active' | 'done' }
  | { type: 'delta'; text: string }
  | { type: 'done'; turn: TurnView; credits: Credits; themeCopyId: string | null }
  | { type: 'error'; code: 'limit' | 'ai' | 'unavailable'; message: string; credits: Credits }

// ── helpers ──────────────────────────────────────────────────────────────────

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')
const BENGALI = /[\u0980-\u09FF]/

/**
 * The language the builder's own screen and system messages speak. English for now, whatever the shop's language is;
 * Bangla is kept (the `bn` strings here and in the screen) and comes back by returning it from here.
 */
export function builderUiLanguage(_shop?: Pick<Shop, 'language'>): Lang {
  return 'en'
}

/** The language to answer in: Bangla when the message is written in Bangla script, else the builder's language */
export function languageOf(message: string, shop: Pick<Shop, 'language'>): Lang {
  if (BENGALI.test(message)) return 'bn'
  if (/[a-z]{3,}/i.test(message)) return 'en'
  return builderUiLanguage(shop)
}

/**
 * The description the AI gets: the original brief, then every change asked for so far in order (the latest wins).
 * When it grows past the cap the oldest changes go first; the original brief is always kept.
 */
export function composeBrief(original: string | null, changes: string[]): string {
  const base = (original?.trim() || changes[0]?.trim() || '').slice(0, 1500)
  const rest = original?.trim() ? changes : changes.slice(1)
  const list = rest.map((c) => c.trim()).filter(Boolean)
  const head = 'Changes the owner asked for, in order (a later one wins over an earlier one):'
  let kept = list
  const render = (items: string[]) => (items.length ? `${base}\n\n${head}\n${items.map((c) => `- ${c}`).join('\n')}` : base)
  while (kept.length && render(kept).length > MAX_BRIEF) kept = kept.slice(1)
  return render(kept).slice(0, MAX_BRIEF)
}

/** What the assistant says after a change: what it made, in the customer's language */
export function replyFor(spec: SiteSpec, kind: 'build' | 'edit', lang: Lang, sections: number): string {
  const names = spec.sections
    .map((s) => (s as { name?: string; type: string }).name?.trim() || s.type.replace(/^lib-/, ''))
    .filter(Boolean)
    .slice(0, 6)
  const list = names.join(', ')
  if (lang === 'bn') {
    const head = kind === 'build' ? `"${spec.siteName}" সাইটটি তৈরি করেছি।` : 'আপনার পরিবর্তন সাইটে যোগ করেছি।'
    return [
      head,
      spec.tagline ? `ট্যাগলাইন: ${spec.tagline}` : '',
      sections ? `হোম পেজে ${sections}টি সেকশন: ${list}।` : '',
      `মূল রং ${spec.palette.primary}, ফন্ট ${spec.fonts.heading}।`,
      kind === 'build'
        ? 'ডান পাশে প্রিভিউ দেখুন। কিছু বদলাতে চাইলে লিখুন, যেমন "হেডার সবুজ করো" বা "প্রাইসিং সেকশন যোগ করো"।'
        : 'প্রিভিউতে দেখে নিন। ঠিক থাকলে Publish চাপুন, লাইভ সাইটে চলে যাবে।',
    ]
      .filter(Boolean)
      .join('\n')
  }
  const head = kind === 'build' ? `I built "${spec.siteName}".` : 'Done, I applied your change.'
  return [
    head,
    spec.tagline ? `Tagline: ${spec.tagline}` : '',
    sections ? `The home page has ${sections} sections: ${list}.` : '',
    `Main colour ${spec.palette.primary}, headings in ${spec.fonts.heading}.`,
    kind === 'build'
      ? 'Have a look at the preview. Ask for any change, like "make the header green" or "add a pricing section".'
      : 'Check the preview. When you like it, press Publish to put it on your live site.',
  ]
    .filter(Boolean)
    .join('\n')
}

/** Allow root-relative paths (not protocol-relative //) and https URLs hosted on this platform. */
export function isAllowedAttachmentUrl(url: string): boolean {
  if (!url || /[\s"'<>]/.test(url)) return false
  if (url.startsWith('/')) return !url.startsWith('//')
  if (!url.startsWith('https://')) return false
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    const appHost = (() => {
      try {
        return new URL(process.env.APP_URL ?? 'https://aisitebuilder.softochain.com').hostname.toLowerCase()
      } catch {
        return 'aisitebuilder.softochain.com'
      }
    })()
    if (host === appHost || host.endsWith(`.${appHost}`)) return true
    if (host === 'aisitebuilder.softochain.com' || host.endsWith('.aisitebuilder.softochain.com')) return true
    if (host === 'localhost' || host === '127.0.0.1') return true
    return false
  } catch {
    return false
  }
}

const LOGO_KEY_RE = /logo/i
const LOGO_SKIP_RE = /width|size|height|position/i
const LOGO_OTHER_EDIT_RE =
  /(?:^|\s)(?:and|also|with|plus|then|but|color|colour|colur|rong|green|red|blue|yellow|pink|purple|black|white|orange|dark|light|theme|font|fonts|heading|headline|tagline|title|menu|nav|navigation|section|hero|pricing|faq|testimonial|footer|banner|button|btn|layout|product|products|price|size|width|height|bigger|smaller|position|about|contact|page|pages|text|copy|bangla|english|ar|ebong|sathe|aro|boro|bodo|choto|ও|আর|এবং|সাথে|রং|রঙ|ফন্ট|মেনু|সেকশন|হিরো|প্রাইসিং|ফুটার|বাটন|পণ্য|প্রোডাক্ট|টাইটেল|ট্যাগলাইন|বাংলা|ইংরেজি|পেজ|টেক্সট|বড়|ছোট|সাইজ)(?:\s|$)/i
const LOGO_ONLY_EN_RE =
  /^(?:(?:please|plz|pls|kindly)\s+)?(?:(?:just|only)\s+)?(?:(?:add|set|use|put|upload|update|change|replace|apply|make|show)\s+)?(?:(?:this|my|the|our|new)\s+)?(?:logo|this\s+as\s+(?:(?:my|the|our)\s+)?logo)(?:\s+(?:as\s+(?:(?:my|the|our)\s+)?logo|(?:to|in|on|for)\s+(?:(?:my|the|our)\s+)?(?:site|website|store|shop|header|navbar|page)))?(?:\s+(?:please|plz|pls))?$/i
const LOGO_ONLY_BANGLISH_RE =
  /^(?:(?:plz|pls|please|bhai|vai)\s+)?(?:(?:(?:amar|ei|ata|eta|eita|oi|ai)\s+)?(?:(?:site|website|store|shop|header)\s+e\s+)?)?(?:(?:ei|ai|amar|new|this|my|the)\s+)?(?:logo(?:\s*ta)?|(?:ata|eta|eita)\s+logo\s+(?:hishabe|hisebe))(?:\s+(?:(?:site|website|store|shop|header)\s+e))?(?:\s+(?:add|set|use|update|change|replace|upload|put)\s*(?:kore\s*)?(?:koro|korun|daw|dao|den|din)|(?:\s+(?:boshaw|boshao|bosaw|bosao|daw|dao|den|din|lagaw|lagao|lagaao|rakho|rakhen|koro|korun))(?:\s+(?:daw|dao|den|din))?)?(?:\s+(?:please|plz|pls))?$/i
const LOGO_ONLY_BN_RE =
  /^(?:(?:দয়া\s+করে|দয়া\s+করে)\s+)?(?:(?:সাইটে|ওয়েবসাইটে|ওয়েবসাইটে|শপে|স্টোরে|হেডারে)\s+)?(?:(?:এই|আমার|নতুন)\s+)?(?:লোগোটা|লোগো)(?:\s+(?:সাইটে|ওয়েবসাইটে|ওয়েবসাইটে|শপে|স্টোরে|হেডারে))?(?:\s+(?:যোগ|অ্যাড|এড|সেট|ব্যবহার|পরিবর্তন|আপডেট|রিপ্লেস)(?:\s+করে)?(?:\s+(?:করো|করুন|করে|দাও|দিন))?|\s+(?:দাও|দিন|বসাও|বসান|লাগাও|লাগান|রাখো|রাখুন))?$/

/** True only when the user sent a logo (or single image) and asked purely to add/set/update the logo with no other edits. */
export function isLogoOnlyRequest(message: string, attachments: Attachment[]): boolean {
  const safe = attachments.filter((a) => isAllowedAttachmentUrl(a.url))
  if (!safe.length) return false
  const hasLogo = safe.some((a) => a.kind === 'logo')
  const hasImage = safe.some((a) => a.kind === 'image')
  if (hasImage && (hasLogo || safe.length !== 1)) return false
  const normalized = message
    .trim()
    .toLowerCase()
    .replace(/[.!?।,;:"'`()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized || normalized.length > 80) return false
  if (LOGO_OTHER_EDIT_RE.test(normalized)) return false
  return LOGO_ONLY_EN_RE.test(normalized) || LOGO_ONLY_BANGLISH_RE.test(normalized) || LOGO_ONLY_BN_RE.test(normalized)
}

/** Logo into the theme's logo setting (global settings, else a header/page section's); images into empty image settings of
 *  the new home sections, first come first served. Only root-relative paths or https URLs on this platform are used. */
export function placeAttachments(doc: StoredThemeDocument, attachments: Attachment[], definition?: ThemeDefinition): StoredThemeDocument {
  const safe = attachments.filter((a) => isAllowedAttachmentUrl(a.url))
  if (!safe.length) return doc
  const out = structuredClone(doc) as StoredThemeDocument
  const logo = safe.find((a) => a.kind === 'logo')
  if (logo) {
    const settings = (out.settings ??= {}) as Record<string, unknown>
    const key =
      Object.keys(settings).find((k) => LOGO_KEY_RE.test(k) && !LOGO_SKIP_RE.test(k)) ??
      definition?.settings.find((f) => LOGO_KEY_RE.test(f.id) && !LOGO_SKIP_RE.test(f.id) && f.type === 'image')?.id ??
      definition?.settings.find((f) => LOGO_KEY_RE.test(f.id) && !LOGO_SKIP_RE.test(f.id))?.id
    if (key) settings[key] = logo.url
    else {
      let placed = false
      for (const page of Object.values(out.pages ?? {})) {
        for (const s of page?.sections ?? []) {
          const sk = Object.keys(s.settings ?? {}).find((k) => LOGO_KEY_RE.test(k) && !LOGO_SKIP_RE.test(k))
          if (sk) {
            ;(s.settings as Record<string, unknown>)[sk] = logo.url
            placed = true
          }
        }
      }
      if (!placed && definition) {
        for (const page of Object.values(out.pages ?? {})) {
          for (const s of page?.sections ?? []) {
            if (!/header/i.test(s.type)) continue
            const defFields = definition.sections[s.type]?.settings ?? []
            const sk =
              defFields.find((f) => LOGO_KEY_RE.test(f.id) && !LOGO_SKIP_RE.test(f.id) && f.type === 'image')?.id ??
              defFields.find((f) => LOGO_KEY_RE.test(f.id) && !LOGO_SKIP_RE.test(f.id))?.id
            if (sk) {
              ;(s.settings as Record<string, unknown>)[sk] = logo.url
              placed = true
            }
          }
        }
      }
    }
  }
  const images = safe.filter((a) => a.kind === 'image')
  let next = 0
  for (const s of out.pages?.home?.sections ?? []) {
    if (next >= images.length) break
    const sk = Object.keys(s.settings ?? {}).find((k) => /image|photo|picture|background/i.test(k) && !/(alt|overlay|opacity|position|ratio|size)/i.test(k))
    if (sk && !(s.settings as Record<string, unknown>)[sk]) (s.settings as Record<string, unknown>)[sk] = images[next++]!.url
  }
  return out
}

function view(row: SoftochainBuilderTurn): TurnView {
  return {
    id: row.id,
    role: row.role,
    text: row.text,
    status: row.status,
    kind: row.kind ?? null,
    attachments: row.attachments ?? [],
    createdAt: iso(row.createdAt),
    canRestore: row.role === 'assistant' && row.status === 'ok' && row.after !== null,
  }
}

export async function credits(shopId: string): Promise<Credits> {
  const u = await usage(shopId, 1)
  return {
    builds: { used: u.ai_builds_today, limit: u.ai_builds_limit ?? null },
    edits: { used: u.ai_edits_today, limit: u.ai_edits_limit ?? null },
  }
}

async function managed(shopId: string): Promise<{ shop: Shop; sc: SoftochainShop } | null> {
  const [row] = await db
    .select({ shop: shops, sc: softochainShops })
    .from(softochainShops)
    .innerJoin(shops, eq(shops.id, softochainShops.shopId))
    .where(eq(softochainShops.shopId, shopId))
  return row ?? null
}

const sameDoc = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

// ── state ────────────────────────────────────────────────────────────────────

export async function state(shopId: string): Promise<BuilderState> {
  const row = await managed(shopId)
  if (!row) {
    return {
      managed: false,
      shopName: '',
      language: 'en',
      category: null,
      ecommerce: true,
      storefrontUrl: null,
      themeCopyId: null,
      sections: [],
      build: null,
      prompt: null,
      credits: { builds: { used: 0, limit: null }, edits: { used: 0, limit: null } },
      unpublished: false,
      site: { status: 'trial', plan: null, published: false, previewUrl: null, previewReady: false, previewEndsAt: null, daysLeft: null, expiringSoon: false, checkoutUrl: billingUrl() },
      turns: [],
    }
  }
  const { shop, sc } = row
  const live = await themeService.getLive(shopId, db)
  const copy = live ? await themeService.get(shopId, live.id, db) : null
  const storefrontUrl = (await withStorefrontUrl(shop)).storefrontUrl ?? null
  const ready = await previewReady(shop)
  const turns = await db
    .select()
    .from(softochainBuilderTurns)
    .where(eq(softochainBuilderTurns.shopId, shopId))
    .orderBy(desc(softochainBuilderTurns.createdAt))
    .limit(TURNS_SHOWN)
  return {
    managed: true,
    shopName: shop.name,
    language: builderUiLanguage(shop),
    category: sc.category as ShopCategory,
    ecommerce: featureView(sc).features.ecommerce.enabled,
    storefrontUrl,
    themeCopyId: live?.id ?? null,
    sections: sectionLabels((copy?.draft ?? copy?.published) as StoredThemeDocument | null | undefined),
    build: await buildView(db, shopId),
    prompt: sc.prompt ?? null,
    credits: await credits(shopId),
    unpublished: !!copy && copy.draft !== null && !sameDoc(copy.draft, copy.published),
    site: standing(shop, sc, storefrontUrl, ready),
    turns: turns.reverse().map(view),
  }
}

// ── one message ──────────────────────────────────────────────────────────────

let streamDelayMs = 18
/** Tests: no pause between the words of a reply */
export function setStreamDelay(ms: number) {
  streamDelayMs = ms
}
const pause = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

async function insertTurn(values: Omit<typeof softochainBuilderTurns.$inferInsert, 'id' | 'createdAt'>) {
  const [row] = await db
    .insert(softochainBuilderTurns)
    .values({ id: randomUUID(), createdAt: new Date(), ...values })
    .returning()
  return row!
}

export type ChatTarget = { sectionId: string; blockId?: string }
export type ChatInput = { message: string; attachments?: Attachment[]; target?: ChatTarget }

/** The section (and block) a message points at, checked against the site and named from it; null when it is not there */
function resolveTarget(doc: StoredThemeDocument | null, target: ChatTarget | undefined): (ChatTarget & { label: string }) | null {
  if (!doc || !target) return null
  const label = sectionLabels(doc).find((s) => s.id === target.sectionId)?.name
  const section = Object.values(doc.pages ?? {})
    .flatMap((p) => p?.sections ?? [])
    .find((s) => s.id === target.sectionId)
  if (!label || !section) return null
  const blockId = target.blockId && section.blocks?.some((b) => b.id === target.blockId) ? target.blockId : undefined
  return { sectionId: target.sectionId, ...(blockId && { blockId }), label }
}

/** What the AI is told about where the change goes: only there, unless the owner says otherwise */
const scopeNote = (t: ChatTarget & { label: string }) =>
  `[Edit only the "${t.label}" section (id: ${t.sectionId}${t.blockId ? `, block: ${t.blockId}` : ''}) unless the request says otherwise] `

/**
 * Handles one message and streams what happens: the stored message, progress steps, the reply word by word, then
 * `done` (or `error`, with nothing changed). Never throws for an AI or quota failure; the stream ends with `error`.
 */
export async function* chat(shopId: string, userId: string | null, input: ChatInput, signal?: AbortSignal): AsyncGenerator<BuilderEvent> {
  const message = input.message.trim().slice(0, MAX_MESSAGE)
  const attachments = (input.attachments ?? []).slice(0, MAX_ATTACHMENTS)
  const row = await managed(shopId)
  if (!row) {
    yield { type: 'error', code: 'unavailable', message: 'The AI builder is not available for this site.', credits: await credits(shopId).catch(() => ({ builds: { used: 0, limit: null }, edits: { used: 0, limit: null } })) }
    return
  }
  const { shop, sc } = row
  const lang = languageOf(message, shop)

  // A click in the preview names a section: the message is about it, and shows it as @Section
  const pointed = input.target ? await themeService.getLive(shopId, db) : null
  const pointedCopy = pointed ? await themeService.get(shopId, pointed.id, db) : null
  const target = resolveTarget((pointedCopy?.draft ?? pointedCopy?.published ?? null) as StoredThemeDocument | null, input.target)

  const userTurn = await insertTurn({ shopId, role: 'user', text: target ? `@${target.label} ${message}` : message, attachments: attachments.map((a) => a.url), userId })
  yield { type: 'turn', turn: view(userTurn) }
  yield { type: 'step', step: 'read', state: 'active' }

  const history = await db
    .select()
    .from(softochainBuilderTurns)
    .where(eq(softochainBuilderTurns.shopId, shopId))
    .orderBy(asc(softochainBuilderTurns.createdAt))
  const built = history.some((t) => t.role === 'assistant' && t.status === 'ok' && t.kind !== null)
  const job = await buildView(db, shopId)
  const live = await themeService.getLive(shopId, db)
  const kind: 'build' | 'edit' = live && (built || (job && (job.status === 'succeeded' || job.status === 'fallback'))) ? 'edit' : 'build'
  // The brief: the original description (from the order) plus every message, oldest first; the first message stands in
  // for the description when the order had none
  const changes = history.filter((t) => t.role === 'user').map((t) => t.text)
  const brief = composeBrief(sc.prompt, changes)

  const fail = async (code: 'limit' | 'ai' | 'unavailable', text: string): Promise<BuilderEvent> => {
    await insertTurn({ shopId, role: 'assistant', text, status: 'failed', kind: null, userId })
    return { type: 'error', code, message: text, credits: await credits(shopId) }
  }

  let definition: ThemeDefinition
  try {
    const themes = await themesFor(shop)
    definition = (live && themes.find((t) => t.id === live.themeId)) || themes[0]!
    if (!definition) throw new Error('The storefront served no theme')
  } catch (err) {
    log.warn({ shopId, err: err instanceof Error ? err.message : String(err) }, 'builder: theme unreadable')
    yield await fail('unavailable', lang === 'bn' ? 'সাইটের থিম এই মুহূর্তে পড়া যাচ্ছে না। একটু পরে আবার চেষ্টা করুন।' : "I can't read your site's theme right now. Please try again in a minute.")
    return
  }
  yield { type: 'step', step: 'read', state: 'done' }
  if (signal?.aborted) return

  yield { type: 'step', step: 'design', state: 'active' }
  const ecommerce = featureView(sc).features.ecommerce.enabled
  const offered = generatableSections(definition)
  // An edit starts from the site as it is: the AI changes only what was asked, in the language the site is written in
  const base = kind === 'edit' && live ? await themeService.get(shopId, live.id, db) : null
  const baseDoc = (base?.draft ?? base?.published ?? null) as StoredThemeDocument | null

  // Instant logo-only apply: no AI round-trip, undoable via before/after, <1s
  if (kind === 'edit' && live && baseDoc && isLogoOnlyRequest(message, attachments)) {
    const safeAttachments = attachments.filter((a) => isAllowedAttachmentUrl(a.url))
    const logoAttachments: Attachment[] = safeAttachments.some((a) => a.kind === 'logo')
      ? safeAttachments
      : [{ url: safeAttachments[0]!.url, kind: 'logo' }]
    const after = placeAttachments(baseDoc, logoAttachments, definition)
    if (!sameDoc(after, baseDoc)) {
      yield { type: 'step', step: 'design', state: 'done' }
      yield { type: 'step', step: 'apply', state: 'active' }
      await themeService.saveDraft(shopId, live.id, after, db)
      await publishPreview(shopId, sc)
      yield { type: 'step', step: 'apply', state: 'done' }

      const reply =
        lang === 'bn'
          ? 'লোগোটি সাইটে যোগ করা হয়েছে। ডানে প্রিভিউ দেখুন।'
          : 'Logo added to your site. Check the preview on the right.'
      const turn = await insertTurn({
        shopId,
        role: 'assistant',
        text: reply,
        status: 'ok',
        kind: 'edit',
        themeCopyId: live.id,
        before: baseDoc as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
        userId,
      })
      yield { type: 'step', step: 'preview', state: 'active' }
      const words = reply.split(/(\s+)/)
      for (let i = 0; i < words.length; i += 6) {
        if (signal?.aborted) break
        yield { type: 'delta', text: words.slice(i, i + 6).join('') }
        await pause(streamDelayMs)
      }
      yield { type: 'step', step: 'preview', state: 'done' }
      yield { type: 'done', turn: view(turn), credits: await credits(shopId), themeCopyId: live.id }
      return
    }
  }

  const rawCurrent = baseDoc ? currentSite(definition, baseDoc) : undefined
  const current = rawCurrent ? { ...rawCurrent, sections: rawCurrent.sections.slice(0, 12) } : undefined
  const siteLang = kind === 'edit' ? siteLanguage(definition, baseDoc, lang) : lang
  let spec: SiteSpec
  try {
    const result = await aiService.run(
      shopId,
      {
        capability: 'site.build',
        kind,
        userId: userId ?? sc.ownerUserId ?? undefined,
        input: {
          description: brief,
          ...(current && { change: target ? scopeNote(target) + message : message, current }),
          category: sc.category as ShopCategory,
          language: siteLang,
          ecommerce,
          sections: offered.map((s) => ({ ...s, maxBlocks: Math.min(s.maxBlocks, 30) })).slice(0, 30),
          fonts: fontOptions(definition).slice(0, 40),
        },
      },
      db,
    )
    spec = result.output as SiteSpec
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'LIMIT_REACHED') {
      yield await fail(
        'limit',
        lang === 'bn'
          ? `আজকের AI ${kind === 'build' ? 'বিল্ড' : 'এডিট'} সীমা শেষ। কাল আবার চেষ্টা করুন বা প্ল্যান আপগ্রেড করুন।`
          : `You've used today's AI ${kind === 'build' ? 'builds' : 'edits'} on your plan. Try again tomorrow or upgrade your plan.`,
      )
      return
    }
    log.warn({ shopId, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, 'builder: AI failed')
    yield await fail('ai', lang === 'bn' ? 'AI এই মুহূর্তে উত্তর দিতে পারছে না। আপনার সাইটে কিছু বদলায়নি, আবার পাঠিয়ে দেখুন।' : "The AI couldn't answer just now. Nothing on your site changed. Please send it again.")
    return
  }
  yield { type: 'step', step: 'design', state: 'done' }

  yield { type: 'step', step: 'apply', state: 'active' }
  let before: StoredThemeDocument | null = null
  let after: StoredThemeDocument
  let copyId: string
  let sections: number
  if (kind === 'build') {
    const prior = live ? await themeService.get(shopId, live.id, db) : null
    before = (prior?.draft ?? prior?.published ?? null) as StoredThemeDocument | null
    const applied = await db.transaction((tx) => applySpec(tx, shop, definition, spec, ecommerce, live?.id ?? null))
    copyId = applied.themeCopyId!
    sections = applied.sections
    const copy = await themeService.get(shopId, copyId, db)
    after = (copy?.draft ?? copy?.published) as StoredThemeDocument
    if (attachments.length) {
      after = placeAttachments(after, attachments, definition)
      await themeService.saveDraft(shopId, copyId, after, db)
      await themeService.publish(shopId, copyId, db)
    }
    await purgeStorefrontNow(shopId)
  } else {
    copyId = live!.id
    const copy = await themeService.get(shopId, copyId, db)
    before = (copy?.draft ?? copy?.published ?? null) as StoredThemeDocument | null
    const made = themeDocument(definition, spec, before)
    sections = made.sections
    after = placeAttachments(keepUntouched(definition, before, made.document), attachments, definition)
    await themeService.saveDraft(shopId, copyId, after, db)
    await publishPreview(shopId, sc)
  }
  yield { type: 'step', step: 'apply', state: 'done' }

  const reply = replyFor(spec, kind, lang, sections)
  const turn = await insertTurn({
    shopId,
    role: 'assistant',
    text: reply,
    status: 'ok',
    kind,
    themeCopyId: copyId,
    before: before as Record<string, unknown> | null,
    after: after as unknown as Record<string, unknown>,
    userId,
  })
  yield { type: 'step', step: 'preview', state: 'active' }
  // The reply, a few words at a time (the AI answers as a whole; this is how the customer sees it arrive)
  const words = reply.split(/(\s+)/)
  for (let i = 0; i < words.length; i += 6) {
    if (signal?.aborted) break
    yield { type: 'delta', text: words.slice(i, i + 6).join('') }
    await pause(streamDelayMs)
  }
  yield { type: 'step', step: 'preview', state: 'done' }
  yield { type: 'done', turn: view(turn), credits: await credits(shopId), themeCopyId: copyId }
}

// ── versions ─────────────────────────────────────────────────────────────────

/**
 * Puts the draft back to how it was right after an answer (`after`), or right before it (`before`: undo of that step).
 * Recorded as a step of its own, so it can be undone.
 */
export async function restore(shopId: string, turnId: string, which: 'before' | 'after', userId: string | null): Promise<TurnView> {
  const [turn] = await db
    .select()
    .from(softochainBuilderTurns)
    .where(and(eq(softochainBuilderTurns.shopId, shopId), eq(softochainBuilderTurns.id, turnId)))
  const doc = turn?.[which]
  if (!turn || turn.role !== 'assistant' || turn.status !== 'ok' || !doc || !turn.themeCopyId) {
    throw Object.assign(new Error('That version cannot be restored'), { code: 'NOT_FOUND' })
  }
  const copy = await themeService.get(shopId, turn.themeCopyId, db)
  if (!copy) throw Object.assign(new Error('That version belongs to a theme that no longer exists'), { code: 'NOT_FOUND' })
  const current = (copy.draft ?? copy.published) as StoredThemeDocument
  await themeService.saveDraft(shopId, turn.themeCopyId, doc as unknown as StoredThemeDocument, db)
  const owned = await managed(shopId)
  if (owned) await publishPreview(shopId, owned.sc)
  const shop = owned?.shop
  const bn = builderUiLanguage(shop) === 'bn'
  const when = turn.createdAt.toISOString().slice(11, 16)
  const text =
    which === 'before'
      ? bn ? `আগের অবস্থায় ফিরিয়ে দিয়েছি (${when} এর পরিবর্তনের আগে)।` : `Undone: back to how it was before the change at ${when} UTC.`
      : bn ? `${when} এর ভার্সনটি ফিরিয়ে এনেছি।` : `Restored the version from ${when} UTC.`
  const row = await insertTurn({
    shopId,
    role: 'assistant',
    text,
    status: 'ok',
    kind: null,
    themeCopyId: turn.themeCopyId,
    before: current as unknown as Record<string, unknown>,
    after: doc,
    userId,
  })
  return view(row)
}

/** Undo: the latest step that changed the draft goes back to its `before` */
export async function undo(shopId: string, userId: string | null): Promise<TurnView | null> {
  const [last] = await db
    .select()
    .from(softochainBuilderTurns)
    .where(and(eq(softochainBuilderTurns.shopId, shopId), eq(softochainBuilderTurns.role, 'assistant'), eq(softochainBuilderTurns.status, 'ok')))
    .orderBy(desc(softochainBuilderTurns.createdAt))
    .limit(1)
  if (!last?.before) return null
  return restore(shopId, last.id, 'before', userId)
}

/** The sections the owner can point at in the preview (the screen refreshes them after every change) */
export async function sections(shopId: string): Promise<SectionLabel[]> {
  const live = await themeService.getLive(shopId, db)
  const copy = live ? await themeService.get(shopId, live.id, db) : null
  return sectionLabels((copy?.draft ?? copy?.published) as StoredThemeDocument | null | undefined)
}

type Settings = Record<string, unknown>

/**
 * Puts `to` where `from` is the whole value of a text setting, looking through the given groups of settings in order and,
 * in each, for the exact text before the same text with its edges trimmed (the page may have trimmed it). Only setting
 * values change: never an id, a type or a key. Edits the settings objects in place; false when no setting holds that text.
 */
export function replaceSettingText(groups: (Settings | undefined)[][], from: string, to: string): boolean {
  const matchers: ((value: string) => boolean)[] = [(v) => v === from, (v) => v.trim() === from.trim()]
  for (const group of groups) {
    for (const isSame of matchers) {
      for (const settings of group) {
        for (const [key, value] of Object.entries(settings ?? {})) {
          if (typeof value !== 'string' || !isSame(value)) continue
          ;(settings as Settings)[key] = to
          return true
        }
      }
    }
  }
  return false
}

export type InlineEditInput = { sectionId: string; blockId?: string; originalText: string; newText: string }
export type InlineEditResult = { ok: true; matched: true; turn: TurnView } | { ok: false; matched: false }

/**
 * A text double-clicked in the preview and rewritten there. When that text is a setting of the site (in the block that
 * was clicked, else the section, else the theme's own settings) it is replaced in the draft: the same kind of step as an
 * AI change (a version, so Undo works), published at once on a preview site, and no AI credit used. Text the document does
 * not hold word for word (a label the theme computes, a translation) is not changed: `matched: false`.
 */
export async function inlineEdit(shopId: string, userId: string | null, input: InlineEditInput): Promise<InlineEditResult> {
  const row = await managed(shopId)
  const live = row ? await themeService.getLive(shopId, db) : null
  const copy = live ? await themeService.get(shopId, live.id, db) : null
  const before = (copy?.draft ?? copy?.published ?? null) as StoredThemeDocument | null
  if (!row || !live || !before) return { ok: false, matched: false }

  const after = structuredClone(before)
  const places = Object.values(after.pages ?? {})
    .flatMap((p) => p?.sections ?? [])
    .filter((s) => s.id === input.sectionId)
  const block = input.blockId ? places.flatMap((s) => s.blocks ?? []).filter((b) => b.id === input.blockId) : []
  const found = replaceSettingText(
    [block.map((b) => b.settings), places.flatMap((s) => [s.settings, ...(s.blocks ?? []).map((b) => b.settings)]), [after.settings]],
    input.originalText,
    input.newText,
  )
  if (!found || sameDoc(after, before)) return { ok: false, matched: false }

  try {
    await themeService.saveDraft(shopId, live.id, after, db)
  } catch (err) {
    log.warn({ shopId, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, 'builder: inline edit refused')
    return { ok: false, matched: false }
  }
  await publishPreview(shopId, row.sc)
  const label = sectionLabels(before).find((s) => s.id === input.sectionId)?.name
  const turn = await insertTurn({
    shopId,
    role: 'assistant',
    text: label ? `Updated text in ${label}.` : 'Updated text.',
    status: 'ok',
    kind: 'edit',
    themeCopyId: live.id,
    before: before as unknown as Record<string, unknown>,
    after: after as unknown as Record<string, unknown>,
    userId,
  })
  return { ok: true, matched: true, turn: view(turn) }
}

/** A site that is not on a paid plan is a public preview: every change shows on the shareable link at once. A paid site
 *  keeps edits as a draft until Publish. The storefront's page cache is emptied before this returns, so the next load
 *  (and the `done` the browser waits for) already shows the change. */
async function publishPreview(shopId: string, sc: SoftochainShop) {
  if (effectiveStatus(sc) === 'active') return
  const live = await themeService.getLive(shopId, db)
  if (!live) return
  await themeService.publish(shopId, live.id, db)
  await purgeStorefrontNow(shopId)
}

export type PublishResult =
  | { published: true; storefrontUrl: string | null }
  | { published: false; reason: 'subscription_required' | 'no_site'; storefrontUrl: string | null; checkoutUrl: string | null }

/** Publish: the live copy's draft becomes what the storefront shows (and a theme version, for Online store → Themes) */
export async function publish(shopId: string): Promise<PublishResult> {
  const row = await managed(shopId)
  const live = await themeService.getLive(shopId, db)
  if (!row || !live) return { published: false, reason: 'no_site', storefrontUrl: null, checkoutUrl: null }
  // Going live needs a paid plan: without one the site stays a preview
  if (effectiveStatus(row.sc) !== 'active') {
    const url = (await withStorefrontUrl(row.shop)).storefrontUrl ?? null
    return { published: false, reason: 'subscription_required', storefrontUrl: url, checkoutUrl: standing(row.shop, row.sc, url, false).checkoutUrl }
  }
  await themeService.publish(shopId, live.id, db)
  await purgeStorefrontNow(shopId)
  return { published: true, storefrontUrl: (await withStorefrontUrl(row.shop)).storefrontUrl ?? null }
}
