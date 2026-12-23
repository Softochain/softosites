// Snippets, SEO overrides and redirects: the shop-scoped records behind the admin pages, and the cached page config the
// storefront asks for. Every query is scoped by shop id.
import { and, asc, desc, eq, or, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { validateJsonLd } from './config'
import { marketingEvents, marketingRedirects, marketingSeo, marketingSnippets, type SeoTarget, type SnippetLocation, type ConsentCategory, type Hreflang } from './marketing.schema'
import { normalizePath, renderPage, seoTargetsFor, type PageConfig, type PageInfo } from './render'
import { bumpVersion, getSettings, settingsVersion } from './settings'

export class MarketingInputError extends Error {}

// ── snippets ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type SnippetInput = { name: string; location: SnippetLocation; code: string; enabled?: boolean; position?: number; pages?: string[]; consent?: ConsentCategory }

export const MAX_SNIPPET_BYTES = 64_000
export const MAX_SNIPPETS = 50

export const listSnippets = (conn: Conn, shopId: string) =>
  conn.select().from(marketingSnippets).where(eq(marketingSnippets.shopId, shopId)).orderBy(asc(marketingSnippets.location), asc(marketingSnippets.position), asc(marketingSnippets.createdAt))

function checkSnippet(input: Partial<SnippetInput>) {
  if (input.code !== undefined && Buffer.byteLength(input.code) > MAX_SNIPPET_BYTES) throw new MarketingInputError('A snippet can be at most 64 KB')
  if (input.pages) input.pages = input.pages.map((p) => normalizePath(p)).filter(Boolean).slice(0, 50)
}

export async function createSnippet(conn: Conn, shopId: string, input: SnippetInput) {
  checkSnippet(input)
  const [{ count }] = (await conn.select({ count: sql<number>`count(*)::int` }).from(marketingSnippets).where(eq(marketingSnippets.shopId, shopId))) as [{ count: number }]
  if (count >= MAX_SNIPPETS) throw new MarketingInputError(`At most ${MAX_SNIPPETS} snippets per shop`)
  const position = input.position ?? count
  const [row] = await conn.insert(marketingSnippets).values({ shopId, ...input, position }).returning()
  bumpVersion(shopId)
  return row!
}

export async function updateSnippet(conn: Conn, shopId: string, id: string, input: Partial<SnippetInput>) {
  checkSnippet(input)
  const [row] = await conn
    .update(marketingSnippets)
    .set({ ...input, updatedAt: new Date() })
    .where(and(eq(marketingSnippets.shopId, shopId), eq(marketingSnippets.id, id)))
    .returning()
  bumpVersion(shopId)
  return row ?? null
}

export async function removeSnippet(conn: Conn, shopId: string, id: string) {
  const gone = await conn.delete(marketingSnippets).where(and(eq(marketingSnippets.shopId, shopId), eq(marketingSnippets.id, id))).returning({ id: marketingSnippets.id })
  bumpVersion(shopId)
  return gone.length > 0
}

/** Sets the load order: the ids in the order they should load */
export async function reorderSnippets(conn: Conn, shopId: string, ids: string[]) {
  await conn.transaction(async (tx) => {
    for (const [position, id] of ids.entries()) {
      await tx.update(marketingSnippets).set({ position }).where(and(eq(marketingSnippets.shopId, shopId), eq(marketingSnippets.id, id)))
    }
  })
  bumpVersion(shopId)
}

// ── SEO overrides ───────────────────────────────────────────────────────────────────────────────────────────────────
export type SeoInput = {
  target: SeoTarget
  key: string
  title?: string | null
  description?: string | null
  canonical?: string | null
  noindex?: boolean
  nofollow?: boolean
  socialTitle?: string | null
  socialDescription?: string | null
  socialImage?: string | null
  jsonLd?: string | null
  hreflang?: Hreflang[]
  focusKeyword?: string | null
}

export const listSeo = (conn: Conn, shopId: string) =>
  conn.select().from(marketingSeo).where(eq(marketingSeo.shopId, shopId)).orderBy(asc(marketingSeo.target), asc(marketingSeo.key))

export async function upsertSeo(conn: Conn, shopId: string, input: SeoInput) {
  const key = input.target === 'path' ? normalizePath(input.key) : input.key.trim()
  if (!key) throw new MarketingInputError('Choose what this applies to')
  if (input.jsonLd) {
    const check = validateJsonLd(input.jsonLd)
    if (!check.ok) throw new MarketingInputError(check.error)
  }
  const values = { ...input, key, updatedAt: new Date() }
  const [row] = await conn
    .insert(marketingSeo)
    .values({ shopId, ...values })
    .onConflictDoUpdate({ target: [marketingSeo.shopId, marketingSeo.target, marketingSeo.key], set: values })
    .returning()
  bumpVersion(shopId)
  return row!
}

export async function removeSeo(conn: Conn, shopId: string, id: string) {
  const gone = await conn.delete(marketingSeo).where(and(eq(marketingSeo.shopId, shopId), eq(marketingSeo.id, id))).returning({ id: marketingSeo.id })
  bumpVersion(shopId)
  return gone.length > 0
}

// ── redirects ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const listRedirects = (conn: Conn, shopId: string) =>
  conn.select().from(marketingRedirects).where(eq(marketingRedirects.shopId, shopId)).orderBy(asc(marketingRedirects.fromPath))

/** A target is a path on the shop or an absolute http(s) address; never a script URL */
export function checkRedirectTarget(to: string) {
  const v = to.trim()
  if (v.startsWith('/') && !v.startsWith('//')) return v
  try {
    const u = new URL(v)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
  } catch {
    // falls through
  }
  throw new MarketingInputError('The target must be a path like /products/new or a full https:// address')
}

export async function createRedirect(conn: Conn, shopId: string, input: { fromPath: string; toUrl: string; status?: 301 | 302 }) {
  const fromPath = normalizePath(input.fromPath)
  if (fromPath === '/') throw new MarketingInputError('The home page cannot be redirected')
  const toUrl = checkRedirectTarget(input.toUrl)
  if (toUrl === fromPath) throw new MarketingInputError('A redirect cannot point to itself')
  const [row] = await conn
    .insert(marketingRedirects)
    .values({ shopId, fromPath, toUrl, status: input.status ?? 301 })
    .onConflictDoUpdate({ target: [marketingRedirects.shopId, marketingRedirects.fromPath], set: { toUrl, status: input.status ?? 301 } })
    .returning()
  return row!
}

export async function removeRedirect(conn: Conn, shopId: string, id: string) {
  const gone = await conn.delete(marketingRedirects).where(and(eq(marketingRedirects.shopId, shopId), eq(marketingRedirects.id, id))).returning({ id: marketingRedirects.id })
  return gone.length > 0
}

/** The redirect for a path that would otherwise be a 404, counting the hit */
export async function findRedirect(conn: Conn, shopId: string, path: string) {
  const fromPath = normalizePath(path)
  const [row] = await conn
    .update(marketingRedirects)
    .set({ hits: sql`${marketingRedirects.hits} + 1` })
    .where(and(eq(marketingRedirects.shopId, shopId), eq(marketingRedirects.fromPath, fromPath)))
    .returning({ to: marketingRedirects.toUrl, status: marketingRedirects.status })
  return row ?? null
}

// ── events (the admin's delivery log) ───────────────────────────────────────────────────────────────────────────────
export async function recentEvents(conn: Conn, shopId: string, limit = 50) {
  return conn
    .select({
      id: marketingEvents.id,
      platform: marketingEvents.platform,
      eventName: marketingEvents.eventName,
      eventId: marketingEvents.eventId,
      status: marketingEvents.status,
      attempts: marketingEvents.attempts,
      responseStatus: marketingEvents.responseStatus,
      lastError: marketingEvents.lastError,
      test: marketingEvents.test,
      createdAt: marketingEvents.createdAt,
      lastAttemptAt: marketingEvents.lastAttemptAt,
    })
    .from(marketingEvents)
    .where(eq(marketingEvents.shopId, shopId))
    .orderBy(desc(marketingEvents.createdAt))
    .limit(limit)
}

// ── the storefront's page config, cached per process ──────────────────────────────────────────────────────────────
const CACHE_MS = 30_000
const MAX_ENTRIES = 5000
const cache = new Map<string, { at: number; version: number; value: PageConfig }>()

export async function pageConfig(conn: Conn, shop: { id: string; name: string }, page: PageInfo, origin: string): Promise<PageConfig> {
  const key = `${shop.id}|${origin}|${normalizePath(page.path)}|${page.template ?? ''}|${page.handle ?? ''}`
  const version = settingsVersion(shop.id)
  const hit = cache.get(key)
  if (hit && hit.version === version && Date.now() - hit.at < CACHE_MS) return hit.value
  const targets = seoTargetsFor(page)
  const [settings, snippets, overrides] = await Promise.all([
    getSettings(conn, shop.id),
    conn.select().from(marketingSnippets).where(and(eq(marketingSnippets.shopId, shop.id), eq(marketingSnippets.enabled, true))),
    conn
      .select()
      .from(marketingSeo)
      .where(and(eq(marketingSeo.shopId, shop.id), or(...targets.map((t) => and(eq(marketingSeo.target, t.target), eq(marketingSeo.key, t.key)))))),
  ])
  // The most specific override wins: the resource's own before its path
  const seo = targets.map((t) => overrides.find((o) => o.target === t.target && o.key === t.key)).find(Boolean) ?? null
  const value = renderPage({ config: settings.config, snippets, seo, page, origin, shopName: shop.name })
  if (cache.size >= MAX_ENTRIES) cache.clear()
  cache.set(key, { at: Date.now(), version, value })
  return value
}

export const clearPageCache = () => cache.clear()
