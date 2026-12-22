// Tables of the marketing module: per-shop tracking settings (public ids in `config`, tokens sealed with
// @shopnex/db/secrets), custom head/body snippets, SEO overrides per page, redirects, the server-side event outbox and
// the browser identifiers (fbp, fbc, ttclid...) a cart was seen with. Every row is shop-scoped and cascades with the shop.
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'
import type { MarketingConfig } from './config'

export const marketingSettings = pgTable('marketing_settings', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  /** Public settings only (ids, verification codes, consent, schema info). Rendered into cached HTML, so never secrets */
  config: jsonb('config').$type<MarketingConfig>().notNull().default({} as MarketingConfig),
  /** Sealed with encryptSecret; never sent to the browser or logged */
  metaAccessToken: text('meta_access_token'),
  ga4ApiSecret: text('ga4_api_secret'),
  tiktokAccessToken: text('tiktok_access_token'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const SNIPPET_LOCATIONS = ['head', 'body_start', 'body_end'] as const
export type SnippetLocation = (typeof SNIPPET_LOCATIONS)[number]
export const CONSENT_CATEGORIES = ['none', 'analytics', 'marketing'] as const
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number]

export const marketingSnippets = pgTable(
  'marketing_snippets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    location: text('location').$type<SnippetLocation>().notNull(),
    code: text('code').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** Load order inside its location, lowest first */
    position: integer('position').notNull().default(0),
    /** Empty = every page; otherwise path patterns like `/products/*` or `/`, one per entry */
    pages: text('pages').array().notNull().default([]),
    /** Scripts in a consented snippet wait until the visitor allows that category */
    consent: text('consent').$type<ConsentCategory>().notNull().default('none'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('marketing_snippets_shop_idx').on(t.shopId, t.location, t.position)],
)

export const SEO_TARGETS = ['product', 'collection', 'page', 'landing', 'path'] as const
export type SeoTarget = (typeof SEO_TARGETS)[number]
export type Hreflang = { lang: string; url: string }

export const marketingSeo = pgTable(
  'marketing_seo',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    /** What it overrides: a product/collection/page/landing page by handle, or any storefront path */
    target: text('target').$type<SeoTarget>().notNull(),
    key: text('key').notNull(),
    title: text('title'),
    description: text('description'),
    canonical: text('canonical'),
    noindex: boolean('noindex').notNull().default(false),
    nofollow: boolean('nofollow').notNull().default(false),
    socialTitle: text('social_title'),
    socialDescription: text('social_description'),
    socialImage: text('social_image'),
    /** Extra JSON-LD for this page, validated JSON (an object or an array of objects) */
    jsonLd: text('json_ld'),
    hreflang: jsonb('hreflang').$type<Hreflang[]>().notNull().default([]),
    /** The keyword the checklist scores against */
    focusKeyword: text('focus_keyword'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('marketing_seo_target_idx').on(t.shopId, t.target, t.key)],
)

export const marketingRedirects = pgTable(
  'marketing_redirects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    fromPath: text('from_path').notNull(),
    toUrl: text('to_url').notNull(),
    status: integer('status').notNull().default(301),
    hits: integer('hits').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('marketing_redirects_from_idx').on(t.shopId, t.fromPath)],
)

export const PLATFORMS = ['meta', 'ga4', 'tiktok'] as const
export type Platform = (typeof PLATFORMS)[number]
export const EVENT_STATUSES = ['pending', 'succeeded', 'failed', 'skipped'] as const
export type EventStatus = (typeof EVENT_STATUSES)[number]

/** Outbox of server-side events: one row per platform; the same event_id the browser pixel used, so platforms deduplicate */
export const marketingEvents = pgTable(
  'marketing_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    platform: text('platform').$type<Platform>().notNull(),
    eventName: text('event_name').notNull(),
    eventId: text('event_id').notNull(),
    /** What happened, platform-neutral (see TrackedEvent); the platform body is built when sending, with fresh settings */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<EventStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    responseStatus: integer('response_status'),
    lastError: text('last_error'),
    /** Sent with the platform's test code (Meta test_event_code, TikTok test_event_code, GA4 debug endpoint) */
    test: boolean('test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('marketing_events_dedup_idx').on(t.shopId, t.platform, t.eventName, t.eventId),
    index('marketing_events_due_idx').on(t.status, t.nextAttemptAt),
    index('marketing_events_shop_idx').on(t.shopId, t.createdAt),
  ],
)

/** The ad identifiers a browser had when it last used a cart, so the server Purchase can carry them (keyed by sha256 of the cart token) */
export const marketingBrowserContext = pgTable(
  'marketing_browser_context',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    cartHash: text('cart_hash').notNull(),
    fbp: text('fbp'),
    fbc: text('fbc'),
    ttclid: text('ttclid'),
    ttp: text('ttp'),
    gaClientId: text('ga_client_id'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    pageUrl: text('page_url'),
    /** What the visitor allowed when this was recorded */
    analytics: boolean('analytics').notNull().default(false),
    marketing: boolean('marketing').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.cartHash] }), index('marketing_browser_context_updated_idx').on(t.updatedAt)],
)

export type MarketingSnippet = typeof marketingSnippets.$inferSelect
export type MarketingSeo = typeof marketingSeo.$inferSelect
export type MarketingRedirect = typeof marketingRedirects.$inferSelect
export type MarketingEvent = typeof marketingEvents.$inferSelect
