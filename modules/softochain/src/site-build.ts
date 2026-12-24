// The AI site builder (A4): when a preview is created from the customer's description, a job turns that description into a
// starter site (theme colours and fonts, a home page of library sections with copy in Bangla or English, an About page,
// the main menu, SEO and, for shops that sell, a few draft products). It runs after the preview exists, so the create call
// answers at once; FOSSBilling shows the job's status from the shop view (`build`). One job per shop (the row's primary key),
// so a retried create or a second kick never builds twice. When the AI can't answer (no quota, provider down, invalid
// output) the category's template is applied instead, so the preview never stays on the bare default theme.
//
// Safety: the AI only fills section types the theme's library offers, each answer is checked against the section's schema
// (validateGeneratedSection: unknown settings dropped, links kept on the shop), text is stripped of HTML, and lib-custom-html
// is never generated. Nothing here writes code or markup the merchant didn't type.
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { aiService } from '@shopnex/ai'
import type { AiOutput } from '@shopnex/marketplace-sdk/ai'
import { escapeHtml, productService } from '@shopnex/catalog'
import { menuService, pageService, type StoredMenuItem } from '@shopnex/content'
import { shops, type Shop } from '@shopnex/core/schema'
import { db, type Conn } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { purgeStorefront } from '@shopnex/rpc'
import {
  defaultDocument,
  generatableSections,
  isThemeGlobalSection,
  parseThemeManifest,
  THEME_DEFINITION_PATH,
  validateGeneratedSection,
  type GeneratedSection,
  type ThemeDefinition,
  type ThemeSection,
} from '@shopnex/storefront-sdk/theme'
import { themeService, type StoredThemeDocument } from '@shopnex/theme'
import { withStorefrontUrl } from '@shopnex/tenancy'
import { featureView } from './features'
import { softochainShops, softochainSiteBuilds, type ShopCategory, type SiteBuildStatus } from './softochain.schema'

const log = createLogger('softochain')
const HOME = 'home'
/** A job still queued or running after this long died with its process: the sweeper starts it again */
export const STALE_AFTER_MS = 10 * 60 * 1000
/** Attempts before a job is left `failed` (the customer can still retry it) */
export const MAX_ATTEMPTS = 3

export type SiteBuildView = { status: SiteBuildStatus; updated_at: string } | null
export type SiteSpec = AiOutput<'site.build'>
export type Lang = 'bn' | 'en'

// ── where the theme definition comes from ────────────────────────────────────

/** The storefront's theme manifest. SITE_BUILD_STOREFRONT_URL points the server at the storefront directly (an internal
 *  address); otherwise the shop's own storefront URL is used, as the admin's theme pages do. Replaceable in tests. */
export type ThemeSource = (shop: Shop) => Promise<ThemeDefinition[]>

/** Addresses that can serve the theme manifest, best first: the internal storefront, the shop's own address, the
 *  platform's default storefront. A new shop's own address (wildcard DNS, certificate) may not answer yet, and the
 *  manifest is the same for every shop, so a build never waits on it. */
export async function themeSourceUrls(shop: Shop): Promise<string[]> {
  const own = (await withStorefrontUrl(shop)).storefrontUrl
  const list = [process.env.SITE_BUILD_STOREFRONT_URL, own, process.env.STOREFRONT_URL]
    .map((u) => u?.trim().replace(/\/$/, ''))
    .filter((u): u is string => !!u)
  return [...new Set(list)]
}

export const fetchThemes: ThemeSource = async (shop) => {
  const bases = await themeSourceUrls(shop)
  if (!bases.length) throw new Error('The shop has no storefront URL')
  const errors: string[] = []
  for (const base of bases) {
    try {
      const res = await fetch(new URL(THEME_DEFINITION_PATH, base), { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      if (!res.ok) throw new Error(`answered ${res.status}`)
      const parsed = parseThemeManifest(await res.json())
      if (!parsed.success || !parsed.themes.length) throw new Error('served no valid theme')
      return parsed.themes
    } catch (err) {
      errors.push(`${base}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new Error(`The storefront theme could not be read (${errors.join('; ')})`)
}

let themeSource: ThemeSource = fetchThemes
export function setThemeSource(source: ThemeSource | null) {
  themeSource = source ?? fetchThemes
}
/** The theme definitions the shop's storefront offers (the chat builder reads them as the job does) */
export const themesFor: ThemeSource = (shop) => themeSource(shop)

// ── the job ──────────────────────────────────────────────────────────────────

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')

export async function buildView(conn: Conn, shopId: string): Promise<SiteBuildView> {
  const [row] = await conn
    .select({ status: softochainSiteBuilds.status, updatedAt: softochainSiteBuilds.updatedAt })
    .from(softochainSiteBuilds)
    .where(eq(softochainSiteBuilds.shopId, shopId))
  return row ? { status: row.status as SiteBuildStatus, updated_at: iso(row.updatedAt) } : null
}

const running = new Set<string>()

/** Starts the job in the background, once per process and shop; errors are logged, never thrown to the caller.
 *  SOFTOCHAIN_SITE_BUILD=off leaves jobs queued (tests; a server that must not call the AI). */
export function kickSiteBuild(shopId: string) {
  if (running.has(shopId) || process.env.SOFTOCHAIN_SITE_BUILD === 'off') return
  running.add(shopId)
  void runSiteBuild(shopId)
    .catch((err: unknown) => log.error({ err, shopId }, 'site build crashed'))
    .finally(() => running.delete(shopId))
}

/** Queues the shop's build: one job per shop, a second call is a no-op (false). `conn` may be the create's transaction. */
export async function queueSiteBuild(conn: Conn, shopId: string): Promise<boolean> {
  const inserted = await conn
    .insert(softochainSiteBuilds)
    .values({ shopId, status: 'queued' })
    .onConflictDoNothing()
    .returning({ shopId: softochainSiteBuilds.shopId })
  return inserted.length > 0
}

/**
 * Queues the shop's build (idempotent) and starts it without waiting. Returns whether a job was queued now. `wait` runs it
 * in the caller instead (tests, the server test script).
 */
export async function startSiteBuild(shopId: string, opts: { wait?: boolean } = {}): Promise<boolean> {
  if (!(await queueSiteBuild(db, shopId))) return false
  if (opts.wait) await runSiteBuild(shopId)
  else kickSiteBuild(shopId)
  return true
}

/** Runs a failed build again (the customer's retry). Only a `failed` job restarts; anything else is left as it is. */
export async function retrySiteBuild(shopId: string, opts: { wait?: boolean } = {}): Promise<boolean> {
  const reset = await db
    .update(softochainSiteBuilds)
    .set({ status: 'queued', attempts: 0, error: null, updatedAt: new Date() })
    .where(and(eq(softochainSiteBuilds.shopId, shopId), eq(softochainSiteBuilds.status, 'failed')))
    .returning({ shopId: softochainSiteBuilds.shopId })
  if (!reset.length) return false
  if (opts.wait) await runSiteBuild(shopId)
  else kickSiteBuild(shopId)
  return true
}

/** The sweeper's part: jobs whose process died (still queued or running long after their last change) start again */
export async function resumeStaleBuilds(now = new Date()): Promise<number> {
  const stale = await db
    .select({ shopId: softochainSiteBuilds.shopId, attempts: softochainSiteBuilds.attempts })
    .from(softochainSiteBuilds)
    .where(
      and(
        inArray(softochainSiteBuilds.status, ['queued', 'running']),
        lt(softochainSiteBuilds.updatedAt, new Date(now.getTime() - STALE_AFTER_MS)),
      ),
    )
    .limit(20)
  let resumed = 0
  for (const row of stale) {
    if (row.attempts >= MAX_ATTEMPTS) {
      await db
        .update(softochainSiteBuilds)
        .set({ status: 'failed', error: 'The build stopped before it finished', finishedAt: now, updatedAt: now })
        .where(eq(softochainSiteBuilds.shopId, row.shopId))
      continue
    }
    kickSiteBuild(row.shopId)
    resumed++
  }
  return resumed
}

export type SiteBuildOutcome = { status: SiteBuildStatus; error?: string }

/** The job itself. Exported for tests and the server test script; production starts it with `startSiteBuild`. */
export async function runSiteBuild(shopId: string): Promise<SiteBuildOutcome> {
  const now = new Date()
  const [claimed] = await db
    .update(softochainSiteBuilds)
    .set({ status: 'running', attempts: sql`${softochainSiteBuilds.attempts} + 1`, startedAt: now, updatedAt: now })
    .where(and(eq(softochainSiteBuilds.shopId, shopId), inArray(softochainSiteBuilds.status, ['queued', 'running'])))
    .returning()
  if (!claimed) return { status: 'succeeded' } // finished (or failed) already: nothing to do
  const finish = async (
    status: SiteBuildStatus,
    patch: { error?: string | null; result?: unknown; generationId?: string | null },
  ) => {
    await db
      .update(softochainSiteBuilds)
      .set({
        status,
        finishedAt: new Date(),
        updatedAt: new Date(),
        error: patch.error ?? null,
        result: (patch.result ?? null) as Record<string, unknown> | null,
        generationId: patch.generationId ?? null,
      })
      .where(eq(softochainSiteBuilds.shopId, shopId))
    return { status, ...(patch.error && { error: patch.error }) }
  }

  try {
    const [row] = await db
      .select({ shop: shops, sc: softochainShops })
      .from(softochainShops)
      .innerJoin(shops, eq(shops.id, softochainShops.shopId))
      .where(eq(softochainShops.shopId, shopId))
    if (!row) return finish('failed', { error: 'Shop not found' })
    const { shop, sc } = row
    const lang: Lang = shop.language?.toLowerCase().startsWith('en') ? 'en' : 'bn'
    const category = sc.category as ShopCategory
    const ecommerce = featureView(sc).features.ecommerce.enabled

    const themes = await themeSource(shop)
    const live = await themeService.getLive(shopId, db)
    const definition = (live && themes.find((t) => t.id === live.themeId)) || themes[0]!
    const offered = generatableSections(definition)
    const fonts = fontOptions(definition)

    let spec: SiteSpec
    let status: SiteBuildStatus = 'succeeded'
    let aiError: string | null = null
    let generationId: string | null = null
    if (sc.prompt && offered.length) {
      try {
        const result = await aiService.run(
          shopId,
          {
            capability: 'site.build',
            kind: 'build',
            userId: sc.ownerUserId ?? undefined,
            input: {
              description: sc.prompt,
              category,
              language: lang,
              ecommerce,
              sections: offered.map((s) => ({ ...s, maxBlocks: Math.min(s.maxBlocks, 30) })).slice(0, 30),
              fonts: fonts.slice(0, 40),
            },
          },
          db,
        )
        spec = result.output as SiteSpec
        generationId = result.id
      } catch (err) {
        aiError = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500)
        log.warn({ shopId, err: aiError }, 'site build: AI failed, using the category template')
        spec = templateSpec(category, lang, shop.name, ecommerce)
        status = 'fallback'
      }
    } else {
      spec = templateSpec(category, lang, shop.name, ecommerce)
      status = 'fallback'
      aiError = sc.prompt ? 'The theme offers no library sections' : 'No description was given'
    }

    const applied = await db.transaction((tx) => applySpec(tx, shop, definition, spec, ecommerce, live?.id ?? null))
    const outcome = await finish(status, { error: aiError, result: { ...applied, spec }, generationId })
    purgeStorefront(shopId)
    return outcome
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500)
    log.error({ shopId, err: error }, 'site build failed')
    // Left `running` with attempts to spare, the sweeper tries again; out of attempts it is failed
    if (claimed.attempts < MAX_ATTEMPTS) {
      await db
        .update(softochainSiteBuilds)
        .set({ status: 'queued', error, updatedAt: new Date() })
        .where(eq(softochainSiteBuilds.shopId, shopId))
      return { status: 'queued', error }
    }
    return finish('failed', { error })
  }
}

// ── applying the spec ────────────────────────────────────────────────────────

/** The font names the theme's font settings offer (option values, without "system") */
export function fontOptions(definition: ThemeDefinition): string[] {
  const names = new Set<string>()
  for (const f of definition.settings) {
    if (f.type === 'select' && /font/i.test(f.id))
      for (const o of f.options) if (o.value.toLowerCase() !== 'system') names.add(o.value)
  }
  return [...names]
}

/** Which theme settings take the palette and fonts: the checkout branding names them; otherwise a guess by id */
export function brandSettings(definition: ThemeDefinition) {
  const ids = new Set(definition.settings.map((f) => f.id))
  const colors = definition.settings.filter((f) => f.type === 'color').map((f) => f.id)
  const selects = definition.settings.filter((f) => f.type === 'select' && /font/i.test(f.id)).map((f) => f.id)
  const pick = (named: string | undefined, list: string[], re: RegExp, not?: RegExp) =>
    named && ids.has(named) ? named : list.find((id) => re.test(id) && !(not && not.test(id)))
  const c = definition.checkout
  return {
    primary: pick(c?.accent, colors, /primary|accent/),
    background: pick(c?.background, colors, /body_bg|paper|surface|background|^color_body$|bg/),
    text: pick(c?.text, colors, /text|ink|body_color|contrast/, /button/),
    heading: pick(c?.headingFont, selects, /head/),
    body: pick(c?.bodyFont, selects, /body/),
  }
}

export function themeDocument(
  definition: ThemeDefinition,
  spec: SiteSpec,
  base?: StoredThemeDocument | null,
): {
  document: StoredThemeDocument
  sections: number
} {
  const doc = base
    ? (structuredClone(base) as StoredThemeDocument)
    : (defaultDocument(definition) as StoredThemeDocument)
  const settings = { ...doc.settings }
  const brand = brandSettings(definition)
  const field = (id: string | undefined) => (id ? definition.settings.find((f) => f.id === id) : undefined)
  const setColor = (id: string | undefined, value: string) => {
    if (id && field(id)?.type === 'color' && /^#[0-9a-f]{6}$/i.test(value)) settings[id] = value.toLowerCase()
  }
  setColor(brand.primary, spec.palette.primary)
  setColor(brand.background, spec.palette.background)
  setColor(brand.text, spec.palette.text)
  const setFont = (id: string | undefined, value: string) => {
    const f = field(id)
    if (id && value && f?.type === 'select' && f.options.some((o) => o.value === value)) settings[id] = value
  }
  setFont(brand.heading, spec.fonts.heading)
  setFont(brand.body, spec.fonts.body)
  const footer = definition.settings.find((f) => f.id === 'footer_text' && (f.type === 'text' || f.type === 'textarea'))
  if (footer && spec.footerText) settings[footer.id] = spec.footerText.slice(0, 300)

  const newId = (kind: 'section' | 'block') => `${kind === 'section' ? 's' : 'b'}-${randomUUID().slice(0, 8)}`
  const built: ThemeSection[] = []
  for (const s of spec.sections) {
    const r = validateGeneratedSection(definition, s as GeneratedSection, newId)
    if (r.ok) built.push(r.section)
  }
  const pages = { ...doc.pages }
  if (built.length) {
    const home = pages[HOME]?.sections ?? []
    // The header and footer (global sections) stay where the theme puts them; the page body is replaced
    const globals = home.filter((s) => isThemeGlobalSection(definition, s))
    const top = globals.filter((s) => home.indexOf(s) < home.length / 2)
    const bottom = globals.filter((s) => !top.includes(s))
    pages[HOME] = { ...(pages[HOME] ?? {}), sections: [...top, ...built, ...bottom] }
  }
  return { document: { ...doc, settings, pages }, sections: built.length }
}

// ── editing a site that exists: send the AI the site as it is, and keep what the change did not touch ──────────────

type Gen = { type: string; name: string; settings: { id: string; value: string }[]; blocks: { type: string; settings: { id: string; value: string }[] }[] }

/** The theme settings of a section the AI is allowed to write (text, colours, numbers…): images and the like stay out */
const writable = (definition: ThemeDefinition, type: string) => {
  const g = generatableSections(definition).find((s) => s.type === type)
  return {
    settings: new Set((g?.settings ?? []).map((s) => s.id)),
    blocks: new Map((g?.blocks ?? []).map((b) => [b.type, new Set(b.settings.map((s) => s.id))])),
  }
}
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
const pairs = (values: Record<string, unknown> | undefined, ids: Set<string>) =>
  Object.entries(values ?? {}).filter(([id, v]) => ids.has(id) && v !== undefined && v !== null && v !== '').map(([id, v]) => ({ id, value: asText(v) }))
    .sort((x, y) => x.id.localeCompare(y.id))

/** A stored home section in the shape the AI reads and writes (only what it may write) */
export function toGenerated(definition: ThemeDefinition, s: ThemeSection): Gen {
  const w = writable(definition, s.type)
  return {
    type: s.type,
    name: definition.sections[s.type]?.name ?? s.type,
    settings: pairs(s.settings, w.settings),
    blocks: (s.blocks ?? []).map((b) => ({ type: b.type, settings: pairs(b.settings, w.blocks.get(b.type) ?? new Set()) })),
  }
}

const homeBody = (definition: ThemeDefinition, doc: StoredThemeDocument | null | undefined) =>
  (doc?.pages?.[HOME]?.sections ?? []).filter((s) => !isThemeGlobalSection(definition, s) && writable(definition, s.type).settings.size + writable(definition, s.type).blocks.size > 0)

/** The site as it is now, for an edit: palette, fonts and the home sections the AI can write */
export function currentSite(definition: ThemeDefinition, doc: StoredThemeDocument) {
  const brand = brandSettings(definition)
  const get = (id: string | undefined) => (id && typeof doc.settings[id] === 'string' ? (doc.settings[id] as string) : '')
  return {
    palette: { primary: get(brand.primary), background: get(brand.background), text: get(brand.text) },
    fonts: { heading: get(brand.heading), body: get(brand.body) },
    sections: homeBody(definition, doc).map((s) => toGenerated(definition, s)),
  }
}

/** Bangla when most of the letters of the site's copy are Bangla, else English */
export function siteLanguage(definition: ThemeDefinition, doc: StoredThemeDocument | null | undefined, fallback: Lang): Lang {
  const text = JSON.stringify(homeBody(definition, doc).map((s) => toGenerated(definition, s)))
  const bn = (text.match(/[\u0980-\u09FF]/g) ?? []).length
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  return bn + latin < 20 ? fallback : bn > latin ? 'bn' : 'en'
}

/**
 * After an edit: a home section the AI handed back unchanged is the very section that was there (same id, images and
 * all), so what the owner did not ask to change stays byte for byte. A changed section keeps its images.
 */
export function keepUntouched(definition: ThemeDefinition, before: StoredThemeDocument | null, after: StoredThemeDocument): StoredThemeDocument {
  const old = homeBody(definition, before)
  if (!old.length) return after
  const used = new Set<number>()
  const sections = (after.pages?.[HOME]?.sections ?? []).map((s) => {
    if (isThemeGlobalSection(definition, s)) return s
    const key = JSON.stringify(toGenerated(definition, s))
    const same = old.findIndex((o, i) => !used.has(i) && o.type === s.type && JSON.stringify(toGenerated(definition, o)) === key)
    if (same >= 0) {
      used.add(same)
      return old[same]!
    }
    // Changed: the same slot's images (settings the AI cannot write) stay
    const i = old.findIndex((o, n) => !used.has(n) && o.type === s.type)
    if (i < 0) return s
    used.add(i)
    const o = old[i]!
    const w = writable(definition, s.type)
    const kept = Object.fromEntries(Object.entries(o.settings ?? {}).filter(([id]) => !w.settings.has(id)))
    return { ...s, id: o.id, settings: { ...kept, ...s.settings } }
  })
  // Old sections the AI dropped are gone on purpose (a removal), unless it kept none at all
  // The footer line is not part of what an edit rewrites
  const footer = before?.settings?.footer_text
  const settings = footer === undefined ? after.settings : { ...after.settings, footer_text: footer }
  return { ...after, settings, pages: { ...after.pages, [HOME]: { ...after.pages[HOME], sections } } } as StoredThemeDocument
}

const GENERIC_NAME = /^(my (shop|site|store|website)|untitled|new (shop|site)|test|site|shop|store|p\d+)$/i

/** Writes a site spec into the shop: theme (published), SEO, About page, main menu, starter products. The chat builder's
 *  first message uses it too. */
export async function applySpec(
  tx: Conn,
  shop: Shop,
  definition: ThemeDefinition,
  spec: SiteSpec,
  ecommerce: boolean,
  liveId: string | null,
) {
  // Theme: the live copy's draft when the shop already has one (a rerun of this job), else a new copy that goes live
  let copyId = liveId
  const live = liveId ? await themeService.get(shop.id, liveId, tx) : null
  // From the theme's defaults: the job runs before the customer has edited anything (it never reruns once it finished)
  const { document, sections } = themeDocument(definition, spec)
  if (copyId && live) {
    await themeService.saveDraft(shop.id, copyId, document, tx)
  } else {
    const created = await themeService.create(
      shop.id,
      { themeId: definition.id, name: definition.name, draft: document },
      tx,
    )
    copyId = created.id
  }
  await themeService.publish(shop.id, copyId, tx)

  // Shop: SEO always; the name only when the customer gave a placeholder one
  const name = GENERIC_NAME.test(shop.name.trim()) && spec.siteName ? spec.siteName.slice(0, 100) : shop.name
  await tx
    .update(shops)
    .set({
      name,
      seoTitle: spec.seo.title.slice(0, 200) || null,
      seoDescription: spec.seo.description.slice(0, 500) || null,
    })
    .where(eq(shops.id, shop.id))

  // About page (kept if the shop already has one with that handle)
  let aboutId: string | null = null
  const paragraphs = spec.about.paragraphs.filter(Boolean)
  if (paragraphs.length) {
    const existing = (await pageService.list(shop.id, tx)).find((p) => p.handle === 'about')
    aboutId =
      existing?.id ??
      (
        await pageService.create(
          shop.id,
          {
            title: spec.about.title || 'About',
            handle: 'about',
            bodyHtml: paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n'),
          },
          tx,
        )
      ).id
  }

  // Main menu: home, the catalog (shops that sell), about, search
  const item = (title: string, type: StoredMenuItem['type'], resourceId?: string): StoredMenuItem => ({
    id: randomUUID(),
    title: title.slice(0, 40),
    type,
    ...(resourceId && { resourceId }),
    items: [],
  })
  const items: StoredMenuItem[] = [item(spec.menu.home || 'Home', 'frontpage')]
  if (ecommerce) items.push(item(spec.menu.shop || 'Shop', 'catalog'))
  if (aboutId) items.push(item(spec.menu.about || 'About', 'page', aboutId))
  const main = await menuService.getByHandle(shop.id, 'main-menu', tx)
  if (main) await menuService.update(shop.id, main.id, { items }, tx)
  else await menuService.create(shop.id, { handle: 'main-menu', title: 'Main menu', items }, tx)

  // Starter products: drafts, only into an empty catalog (a rerun never doubles them); no images, the theme's
  // neutral placeholder shows until the owner adds photos
  let products = 0
  if (ecommerce && spec.products.length && (await productService.countUpTo(shop.id, 1, tx)) === 0) {
    for (const p of spec.products.slice(0, 6)) {
      await productService.create(
        shop.id,
        {
          title: p.title,
          status: 'draft',
          descriptionHtml: p.description ? `<p>${escapeHtml(p.description)}</p>` : null,
          productType: p.productType || undefined,
          priceCents: Math.round(Math.max(0, p.price) * 100),
        },
        tx,
      )
      products++
    }
  }
  return { themeCopyId: copyId, themeId: definition.id, sections, aboutPageId: aboutId, products, name }
}

// ── the category templates (when the AI can't answer) ───────────────────────

type Copy = {
  tagline: string
  heroText: string
  button: string
  badges: [string, string][]
  aboutTitle: string
  about: string
  faq: [string, string][]
  cta: string
  ctaText: string
}

const COPY: Record<Lang, Record<'store' | 'service' | 'food' | 'learn' | 'cause' | 'work', Copy>> = {
  bn: {
    store: {
      tagline: 'মানসম্মত পণ্য, সারা দেশে ডেলিভারি',
      heroText: 'আমাদের বাছাই করা পণ্যগুলো দেখুন এবং ঘরে বসেই অর্ডার করুন।',
      button: 'এখনই কিনুন',
      badges: [
        ['দ্রুত ডেলিভারি', 'সারা বাংলাদেশে'],
        ['ক্যাশ অন ডেলিভারি', 'পণ্য হাতে পেয়ে টাকা দিন'],
        ['সহজ রিটার্ন', 'সমস্যা হলে বদলে নিন'],
      ],
      aboutTitle: 'আমাদের সম্পর্কে',
      about: 'আমরা যত্ন নিয়ে পণ্য বাছাই করি, যাতে আপনি সঠিক দামে ভালো জিনিস পান।',
      faq: [
        ['ডেলিভারি কত দিনে হয়?', 'সাধারণত ঢাকায় ১–২ দিন এবং ঢাকার বাইরে ২–৪ দিন।'],
        ['কীভাবে পেমেন্ট করব?', 'ক্যাশ অন ডেলিভারি বা বিকাশ/নগদে পেমেন্ট করতে পারেন।'],
      ],
      cta: 'আজই অর্ডার করুন',
      ctaText: 'প্রশ্ন থাকলে আমাদের সাথে যোগাযোগ করুন।',
    },
    service: {
      tagline: 'আপনার প্রয়োজনে নির্ভরযোগ্য সেবা',
      heroText: 'আমরা কী করি এবং কীভাবে আপনাকে সাহায্য করতে পারি, জেনে নিন।',
      button: 'যোগাযোগ করুন',
      badges: [
        ['অভিজ্ঞ টিম', 'দক্ষ ও বিশ্বস্ত'],
        ['সময়মতো কাজ', 'কথা দিলে কথা রাখি'],
        ['সহায়তা', 'যেকোনো প্রশ্নে পাশে আছি'],
      ],
      aboutTitle: 'আমাদের সম্পর্কে',
      about: 'আমরা গ্রাহকের প্রয়োজন বুঝে মানসম্মত সেবা দিই।',
      faq: [
        ['কীভাবে সেবা নেব?', 'আমাদের সাথে যোগাযোগ করুন, আমরা বিস্তারিত জানিয়ে দেব।'],
        ['খরচ কত?', 'কাজের ধরন অনুযায়ী খরচ জানাতে পারব।'],
      ],
      cta: 'আজই কথা বলুন',
      ctaText: 'আপনার প্রয়োজন জানান, আমরা দ্রুত উত্তর দেব।',
    },
    food: {
      tagline: 'তাজা ও সুস্বাদু খাবার',
      heroText: 'আমাদের মেনু দেখুন এবং পছন্দের খাবার অর্ডার করুন।',
      button: 'মেনু দেখুন',
      badges: [
        ['তাজা উপকরণ', 'প্রতিদিন রান্না'],
        ['দ্রুত ডেলিভারি', 'গরম গরম পৌঁছে যায়'],
        ['পরিচ্ছন্ন রান্নাঘর', 'স্বাস্থ্যসম্মত পরিবেশ'],
      ],
      aboutTitle: 'আমাদের গল্প',
      about: 'ভালো খাবার আর আন্তরিক আতিথেয়তা নিয়েই আমাদের পথচলা।',
      faq: [
        ['ডেলিভারি দেন?', 'হ্যাঁ, নির্দিষ্ট এলাকায় ডেলিভারি দেওয়া হয়।'],
        ['খোলার সময় কখন?', 'প্রতিদিন [সময় লিখুন]।'],
      ],
      cta: 'আজই অর্ডার করুন',
      ctaText: 'টেবিল বুকিং বা অর্ডারের জন্য যোগাযোগ করুন।',
    },
    learn: {
      tagline: 'শিখুন, এগিয়ে যান',
      heroText: 'আমাদের কোর্স ও ক্লাস সম্পর্কে জানুন।',
      button: 'কোর্স দেখুন',
      badges: [
        ['অভিজ্ঞ শিক্ষক', 'হাতে-কলমে শেখা'],
        ['নমনীয় সময়', 'আপনার সুবিধামতো'],
        ['সার্টিফিকেট', 'কোর্স শেষে'],
      ],
      aboutTitle: 'আমাদের সম্পর্কে',
      about: 'আমরা সহজ ও কার্যকর উপায়ে শেখাতে বিশ্বাস করি।',
      faq: [
        ['কীভাবে ভর্তি হব?', 'আমাদের সাথে যোগাযোগ করুন।'],
        ['অনলাইনে ক্লাস হয়?', '[বিস্তারিত লিখুন]'],
      ],
      cta: 'আজই ভর্তি হন',
      ctaText: 'প্রশ্ন থাকলে আমাদের জানান।',
    },
    cause: {
      tagline: 'একসাথে পরিবর্তন আনি',
      heroText: 'আমাদের কাজ ও লক্ষ্য সম্পর্কে জানুন।',
      button: 'যুক্ত হোন',
      badges: [
        ['স্বচ্ছতা', 'প্রতিটি টাকার হিসাব'],
        ['স্বেচ্ছাসেবী', 'নিবেদিত টিম'],
        ['প্রভাব', 'বাস্তব পরিবর্তন'],
      ],
      aboutTitle: 'আমাদের লক্ষ্য',
      about: 'আমরা সমাজের জন্য কাজ করি এবং আপনাকেও পাশে চাই।',
      faq: [
        ['কীভাবে সাহায্য করতে পারি?', 'স্বেচ্ছাসেবী হিসেবে বা অনুদান দিয়ে।'],
        ['অনুদান কোথায় যায়?', '[বিস্তারিত লিখুন]'],
      ],
      cta: 'আমাদের সাথে যুক্ত হোন',
      ctaText: 'যোগাযোগ করুন, একসাথে কাজ করি।',
    },
    work: {
      tagline: 'আমাদের কাজ দেখুন',
      heroText: 'আমাদের নির্বাচিত কাজ ও অভিজ্ঞতা।',
      button: 'যোগাযোগ করুন',
      badges: [
        ['মানসম্মত কাজ', 'প্রতিটি খুঁটিনাটিতে যত্ন'],
        ['সময়মতো ডেলিভারি', 'নির্ধারিত সময়ে'],
        ['যোগাযোগ', 'সহজে কথা বলুন'],
      ],
      aboutTitle: 'আমার সম্পর্কে',
      about: 'আমি যত্ন ও সৃজনশীলতা দিয়ে কাজ করি।',
      faq: [
        ['কীভাবে কাজ শুরু করব?', 'যোগাযোগ করুন, বিস্তারিত আলোচনা করব।'],
        ['কত সময় লাগে?', 'কাজের ধরন অনুযায়ী।'],
      ],
      cta: 'একসাথে কাজ করি',
      ctaText: 'আপনার প্রজেক্ট সম্পর্কে জানান।',
    },
  },
  en: {
    store: {
      tagline: 'Quality products, delivered nationwide',
      heroText: 'Browse our picks and order from home.',
      button: 'Shop now',
      badges: [
        ['Fast delivery', 'All over Bangladesh'],
        ['Cash on delivery', 'Pay when it arrives'],
        ['Easy returns', 'Swap it if something is wrong'],
      ],
      aboutTitle: 'About us',
      about: 'We choose every product with care so you get good things at a fair price.',
      faq: [
        ['How long does delivery take?', 'Usually 1–2 days in Dhaka and 2–4 days elsewhere.'],
        ['How can I pay?', 'Cash on delivery, bKash or Nagad.'],
      ],
      cta: 'Order today',
      ctaText: 'Questions? Get in touch with us.',
    },
    service: {
      tagline: 'Reliable service when you need it',
      heroText: 'Find out what we do and how we can help.',
      button: 'Contact us',
      badges: [
        ['Experienced team', 'Skilled and trusted'],
        ['On time', 'We keep our word'],
        ['Support', 'Here for your questions'],
      ],
      aboutTitle: 'About us',
      about: 'We listen to what our customers need and deliver quality work.',
      faq: [
        ['How do I get started?', 'Contact us and we will share the details.'],
        ['What does it cost?', 'It depends on the work; ask us for a quote.'],
      ],
      cta: 'Talk to us today',
      ctaText: 'Tell us what you need and we will reply quickly.',
    },
    food: {
      tagline: 'Fresh, tasty food',
      heroText: 'See our menu and order your favourites.',
      button: 'See the menu',
      badges: [
        ['Fresh ingredients', 'Cooked daily'],
        ['Fast delivery', 'Arrives hot'],
        ['Clean kitchen', 'Hygiene first'],
      ],
      aboutTitle: 'Our story',
      about: 'Good food and warm hospitality are what we are about.',
      faq: [
        ['Do you deliver?', 'Yes, to selected areas.'],
        ['When are you open?', 'Every day, [add your hours].'],
      ],
      cta: 'Order today',
      ctaText: 'Contact us to book a table or order.',
    },
    learn: {
      tagline: 'Learn and grow',
      heroText: 'Find out about our courses and classes.',
      button: 'See courses',
      badges: [
        ['Experienced teachers', 'Hands-on learning'],
        ['Flexible times', 'When it suits you'],
        ['Certificate', 'When you finish'],
      ],
      aboutTitle: 'About us',
      about: 'We believe in teaching in simple, practical ways.',
      faq: [
        ['How do I enrol?', 'Contact us.'],
        ['Are classes online?', '[Add details]'],
      ],
      cta: 'Enrol today',
      ctaText: 'Questions? Let us know.',
    },
    cause: {
      tagline: 'Making a difference together',
      heroText: 'Learn about our work and our mission.',
      button: 'Get involved',
      badges: [
        ['Transparency', 'Every taka accounted for'],
        ['Volunteers', 'A dedicated team'],
        ['Impact', 'Real change'],
      ],
      aboutTitle: 'Our mission',
      about: 'We work for our community and would love you to join us.',
      faq: [
        ['How can I help?', 'Volunteer or donate.'],
        ['Where do donations go?', '[Add details]'],
      ],
      cta: 'Join us',
      ctaText: 'Get in touch and let us work together.',
    },
    work: {
      tagline: 'See our work',
      heroText: 'Selected work and experience.',
      button: 'Get in touch',
      badges: [
        ['Quality work', 'Care in every detail'],
        ['On time', 'As agreed'],
        ['Easy to reach', 'Just ask'],
      ],
      aboutTitle: 'About me',
      about: 'I work with care and creativity.',
      faq: [
        ['How do we start?', 'Get in touch and we will talk it through.'],
        ['How long does it take?', 'It depends on the project.'],
      ],
      cta: "Let's work together",
      ctaText: 'Tell me about your project.',
    },
  },
}

const GROUP: Record<ShopCategory, keyof (typeof COPY)['en']> = {
  ecommerce: 'store',
  business: 'service',
  portfolio: 'work',
  blog: 'work',
  restaurant: 'food',
  education: 'learn',
  nonprofit: 'cause',
  other: 'service',
}

const PALETTES: Record<keyof (typeof COPY)['en'], SiteSpec['palette']> = {
  store: { primary: '#0f766e', background: '#ffffff', text: '#1f2937' },
  service: { primary: '#1d4ed8', background: '#ffffff', text: '#111827' },
  food: { primary: '#b45309', background: '#fffbf5', text: '#292524' },
  learn: { primary: '#4338ca', background: '#ffffff', text: '#1e1b4b' },
  cause: { primary: '#15803d', background: '#ffffff', text: '#14532d' },
  work: { primary: '#111827', background: '#ffffff', text: '#111827' },
}

const set = (values: Record<string, string>) => Object.entries(values).map(([id, value]) => ({ id, value }))

/** The deterministic starter site for a category: the same section library the AI uses, so it goes through the same checks */
export function templateSpec(category: ShopCategory, lang: Lang, name: string, ecommerce: boolean): SiteSpec {
  const group = ecommerce ? 'store' : (GROUP[category] ?? 'service')
  const c = COPY[lang][group]
  const link = ecommerce ? '/collections/all' : '/pages/about'
  return {
    siteName: name,
    tagline: c.tagline,
    palette: PALETTES[group],
    fonts: { heading: '', body: '' },
    sections: [
      {
        type: 'lib-hero',
        name: 'Hero',
        settings: set({ heading: name, text: c.heroText, button_label: c.button, button_link: link }),
        blocks: [],
      },
      {
        type: 'lib-trust-badges',
        name: 'Why us',
        settings: [],
        blocks: c.badges.map(([title, text], i) => ({
          type: 'badge',
          settings: set({ icon: ['truck', 'cash', 'return'][i]!, title, text }),
        })),
      },
      {
        type: 'lib-rich-text',
        name: c.aboutTitle,
        settings: set({ heading: c.aboutTitle, text: c.about }),
        blocks: [],
      },
      {
        type: 'lib-faq',
        name: 'FAQ',
        settings: [],
        blocks: c.faq.map(([question, answer]) => ({ type: 'question', settings: set({ question, answer }) })),
      },
      {
        type: 'lib-rich-text',
        name: c.cta,
        settings: set({ heading: c.cta, text: c.ctaText, button_label: c.button, button_link: link }),
        blocks: [],
      },
    ],
    about: { title: c.aboutTitle, paragraphs: [c.about] },
    products: [],
    menu:
      lang === 'bn'
        ? { home: 'হোম', shop: 'শপ', about: 'আমাদের সম্পর্কে' }
        : { home: 'Home', shop: 'Shop', about: 'About' },
    footerText: `© ${name}`,
    seo: { title: `${name} | ${c.tagline}`.slice(0, 200), description: c.heroText.slice(0, 500) },
  }
}
