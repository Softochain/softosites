// Admin routes of Settings → Marketing. Owner and admin only (shopManager): these settings put code on every page of
// the shop and hold ad-platform tokens. Tokens are write-only: the admin sees "set" / "not set", never the value.
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import { marketingConfigSchema, validateJsonLd } from './config'
import { seoChecklist } from './checklist'
import * as data from './data'
import { MarketingInputError } from './data'
import { EVENT_NAMES, hashedUser, type TrackedEvent } from './events'
import { CONSENT_CATEGORIES, PLATFORMS, SEO_TARGETS, SNIPPET_LOCATIONS } from './marketing.schema'
import { enqueue, processDue } from './queue'
import { renderPage } from './render'
import { getSettings, saveSettings } from './settings'

const { shopManager } = createProcedures()

const wrap = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof MarketingInputError) throw new ORPCError('BAD_REQUEST', { message: error.message })
    if (error instanceof z.ZodError) throw new ORPCError('BAD_REQUEST', { message: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
    throw error
  }
}

const settingsOutput = z.object({
  config: z.any(),
  secrets: z.object({ meta: z.boolean(), ga4: z.boolean(), tiktok: z.boolean() }),
  updatedAt: z.date().nullable(),
})
const secretInput = z.string().max(1000).nullable().optional()

const snippetOutput = z.object({
  id: z.string(),
  name: z.string(),
  location: z.enum(SNIPPET_LOCATIONS),
  code: z.string(),
  enabled: z.boolean(),
  position: z.number(),
  pages: z.array(z.string()),
  consent: z.enum(CONSENT_CATEGORIES),
  updatedAt: z.date(),
})
const snippetInput = z.object({
  name: z.string().trim().min(1).max(100),
  location: z.enum(SNIPPET_LOCATIONS),
  code: z.string().max(64_000),
  enabled: z.boolean().optional(),
  pages: z.array(z.string().max(300)).max(50).optional(),
  consent: z.enum(CONSENT_CATEGORIES).optional(),
})

const hreflang = z.object({ lang: z.string().regex(/^(x-default|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/), url: z.url({ protocol: /^https?$/ }) })
const seoInput = z.object({
  target: z.enum(SEO_TARGETS),
  key: z.string().trim().min(1).max(300),
  title: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(400).nullable().optional(),
  canonical: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).nullable().optional(),
  noindex: z.boolean().optional(),
  nofollow: z.boolean().optional(),
  socialTitle: z.string().trim().max(200).nullable().optional(),
  socialDescription: z.string().trim().max(400).nullable().optional(),
  socialImage: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).nullable().optional(),
  jsonLd: z.string().max(20_000).nullable().optional(),
  hreflang: z.array(hreflang).max(30).optional(),
  focusKeyword: z.string().trim().max(100).nullable().optional(),
})
const checkOutput = z.object({ score: z.number(), checks: z.array(z.object({ id: z.string(), label: z.string(), ok: z.boolean(), hint: z.string(), weight: z.number() })) })

export const marketing = {
  settings: {
    get: shopManager
      .route({ method: 'GET', path: '/admin/marketing/settings' })
      .output(settingsOutput)
      .handler(({ context }) => getSettings(db, context.shop.id)),
    save: shopManager
      .route({ method: 'PUT', path: '/admin/marketing/settings' })
      .input(
        z.object({
          config: z.record(z.string(), z.unknown()),
          secrets: z.object({ metaAccessToken: secretInput, ga4ApiSecret: secretInput, tiktokAccessToken: secretInput }).optional(),
        }),
      )
      .output(settingsOutput)
      .handler(({ input, context }) => wrap(() => saveSettings(db, context.shop.id, marketingConfigSchema.parse(input.config), input.secrets ?? {}))),
    /** Sends one test event to a platform now and returns its answer (Meta and TikTok use the test event code, GA4 its validation endpoint) */
    test: shopManager
      .route({ method: 'POST', path: '/admin/marketing/test' })
      .input(z.object({ platform: z.enum(PLATFORMS), event: z.enum(EVENT_NAMES).default('Purchase') }))
      .output(z.object({ ok: z.boolean(), status: z.number().nullable(), message: z.string() }))
      .handler(async ({ input, context }) => {
        const shopId = context.shop.id
        const now = Math.floor(Date.now() / 1000)
        const event: TrackedEvent = {
          name: input.event,
          eventId: `test_${now}_${Math.random().toString(36).slice(2, 8)}`,
          time: now,
          value: 1,
          currency: 'BDT',
          items: [{ id: 'test-product', name: 'Test product', price: 1, quantity: 1 }],
          ...(input.event === 'Purchase' && { orderId: `test-${now}` }),
          user: { ...hashedUser({ email: 'test@example.com' }), userAgent: 'SoftoSites test event', ip: '203.0.113.1' },
        }
        const rows = await enqueue(db, shopId, [input.platform], event, { test: true })
        const results = await processDue(db, { ids: rows.map((r) => r.id) })
        const result = rows[0] ? results.get(rows[0].id) : undefined
        if (!result) return { ok: false, status: null, message: 'The test event could not be queued' }
        return { ok: result.ok, status: result.status, message: result.ok ? 'Received by the platform' : (result.error ?? 'Failed') }
      }),
    events: shopManager
      .route({ method: 'GET', path: '/admin/marketing/events' })
      .output(z.array(z.object({ id: z.string(), platform: z.enum(PLATFORMS), eventName: z.string(), eventId: z.string(), status: z.string(), attempts: z.number(), responseStatus: z.number().nullable(), lastError: z.string().nullable(), test: z.boolean(), createdAt: z.date(), lastAttemptAt: z.date().nullable() })))
      .handler(({ context }) => data.recentEvents(db, context.shop.id)),
    /** What a page would get (for the snippet preview): the head and body code, after consent gating and page filters */
    preview: shopManager
      .route({ method: 'POST', path: '/admin/marketing/preview' })
      .input(z.object({ path: z.string().max(300).default('/') }))
      .output(z.object({ head: z.string(), bodyStart: z.string(), bodyEnd: z.string(), jsonLd: z.string() }))
      .handler(async ({ input, context }) => {
        const shopId = context.shop.id
        const [settings, snippets] = await Promise.all([getSettings(db, shopId), data.listSnippets(db, shopId)])
        const page = renderPage({ config: settings.config, snippets, seo: null, page: { path: input.path }, origin: 'https://example.com', shopName: context.shop.name ?? '' })
        return { head: page.head, bodyStart: page.bodyStart, bodyEnd: page.bodyEnd, jsonLd: JSON.stringify(page.jsonLd, null, 2) }
      }),
    validateJsonLd: shopManager
      .route({ method: 'POST', path: '/admin/marketing/json-ld/validate' })
      .input(z.object({ source: z.string().max(20_000) }))
      .output(z.object({ ok: z.boolean(), error: z.string().nullable() }))
      .handler(({ input }) => {
        const r = validateJsonLd(input.source)
        return { ok: r.ok, error: r.ok ? null : r.error }
      }),
  },
  snippets: {
    list: shopManager
      .route({ method: 'GET', path: '/admin/marketing/snippets' })
      .output(z.array(snippetOutput))
      .handler(({ context }) => data.listSnippets(db, context.shop.id)),
    create: shopManager
      .route({ method: 'POST', path: '/admin/marketing/snippets' })
      .input(snippetInput)
      .output(snippetOutput)
      .handler(({ input, context }) => wrap(() => data.createSnippet(db, context.shop.id, input))),
    update: shopManager
      .route({ method: 'PATCH', path: '/admin/marketing/snippets/{id}' })
      .input(snippetInput.partial().extend({ id: z.uuid() }))
      .output(snippetOutput)
      .handler(({ input: { id, ...input }, context }) =>
        wrap(async () => {
          const row = await data.updateSnippet(db, context.shop.id, id, input)
          if (!row) throw new ORPCError('NOT_FOUND', { message: 'Snippet not found' })
          return row
        }),
      ),
    remove: shopManager
      .route({ method: 'DELETE', path: '/admin/marketing/snippets/{id}' })
      .input(z.object({ id: z.uuid() }))
      .output(z.object({ ok: z.boolean() }))
      .handler(async ({ input, context }) => ({ ok: await data.removeSnippet(db, context.shop.id, input.id) })),
    reorder: shopManager
      .route({ method: 'PUT', path: '/admin/marketing/snippets/order' })
      .input(z.object({ ids: z.array(z.uuid()).max(100) }))
      .output(z.object({ ok: z.boolean() }))
      .handler(async ({ input, context }) => {
        await data.reorderSnippets(db, context.shop.id, input.ids)
        return { ok: true }
      }),
  },
  seo: {
    list: shopManager
      .route({ method: 'GET', path: '/admin/marketing/seo' })
      .output(z.array(z.any()))
      .handler(async ({ context }) =>
        (await data.listSeo(db, context.shop.id)).map((row) => ({
          ...row,
          check: seoChecklist({ title: row.title ?? '', description: row.description ?? '', focusKeyword: row.focusKeyword ?? '', slug: row.target === 'path' ? '' : row.key, canonical: row.canonical ?? '', noindex: row.noindex, socialImage: row.socialImage ?? '' }),
        })),
      ),
    save: shopManager
      .route({ method: 'PUT', path: '/admin/marketing/seo' })
      .input(seoInput)
      .output(z.any())
      .handler(({ input, context }) => wrap(() => data.upsertSeo(db, context.shop.id, { ...input, canonical: input.canonical || null, socialImage: input.socialImage || null }))),
    remove: shopManager
      .route({ method: 'DELETE', path: '/admin/marketing/seo/{id}' })
      .input(z.object({ id: z.uuid() }))
      .output(z.object({ ok: z.boolean() }))
      .handler(async ({ input, context }) => ({ ok: await data.removeSeo(db, context.shop.id, input.id) })),
    check: shopManager
      .route({ method: 'POST', path: '/admin/marketing/seo/check' })
      .input(z.object({ title: z.string().max(400), description: z.string().max(800), focusKeyword: z.string().max(100).optional(), slug: z.string().max(300).optional(), canonical: z.string().max(2000).optional(), noindex: z.boolean().optional(), socialImage: z.string().max(2000).optional(), body: z.string().max(200_000).optional() }))
      .output(checkOutput)
      .handler(({ input }) => seoChecklist(input)),
  },
  redirects: {
    list: shopManager
      .route({ method: 'GET', path: '/admin/marketing/redirects' })
      .output(z.array(z.object({ id: z.string(), fromPath: z.string(), toUrl: z.string(), status: z.number(), hits: z.number(), createdAt: z.date() })))
      .handler(({ context }) => data.listRedirects(db, context.shop.id)),
    create: shopManager
      .route({ method: 'POST', path: '/admin/marketing/redirects' })
      .input(z.object({ fromPath: z.string().trim().min(1).max(500), toUrl: z.string().trim().min(1).max(2000), status: z.union([z.literal(301), z.literal(302)]).optional() }))
      .output(z.object({ id: z.string(), fromPath: z.string(), toUrl: z.string(), status: z.number(), hits: z.number(), createdAt: z.date() }))
      .handler(({ input, context }) => wrap(() => data.createRedirect(db, context.shop.id, input))),
    remove: shopManager
      .route({ method: 'DELETE', path: '/admin/marketing/redirects/{id}' })
      .input(z.object({ id: z.uuid() }))
      .output(z.object({ ok: z.boolean() }))
      .handler(async ({ input, context }) => ({ ok: await data.removeRedirect(db, context.shop.id, input.id) })),
  },
}
