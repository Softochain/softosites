// The tables of the landing module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Ad landing pages (SoftoSites): one page per campaign, built from a ready-made template (templates.ts), filled with the
// shop's own products at render time, served at /lp/{slug} on the shop's domain. Each order placed from a page is
// recorded in landing_orders with the ad click that brought the buyer (UTM, fbclid, ttclid).
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'

export const LANDING_STATUSES = ['draft', 'published'] as const
export type LandingStatus = (typeof LANDING_STATUSES)[number]

/** One product on the page, in display order; `highlight` is a short badge ("Best seller") */
export interface LandingProductRef {
  productId: string
  highlight?: string | null
}

export const landingPages = pgTable(
  'landing_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // URL segment: /lp/{slug}
    slug: text('slug').notNull(),
    // Internal name in the admin; the hero headline is what buyers read
    title: text('title').notNull(),
    // A template id from templates.ts (single-long, single-offer, bundle, catalog, flash-sale, preorder)
    template: text('template').notNull(),
    status: text('status').$type<LandingStatus>().notNull().default('draft'),
    products: jsonb('products').$type<LandingProductRef[]>().notNull().default([]),
    // Ordered sections and page settings, validated by landingDocument in landing.contract.ts
    document: jsonb('document').$type<Record<string, unknown>>().notNull().default({}),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ogImage: text('og_image'),
    // Ad landing pages usually stay out of search results: on by default
    noindex: boolean('noindex').notNull().default(true),
    publishedAt: timestamp('published_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('landing_pages_shop_slug_idx').on(t.shopId, t.slug)],
)

export type LandingPage = typeof landingPages.$inferSelect

/** Where a landing page order came from: the ad click ids and UTM tags the page captured */
export interface LandingAttribution {
  utmSource?: string | null
  utmMedium?: string | null
  utmCampaign?: string | null
  utmContent?: string | null
  utmTerm?: string | null
  fbclid?: string | null
  ttclid?: string | null
  gclid?: string | null
  fbp?: string | null
  fbc?: string | null
  referrer?: string | null
}

export const landingOrders = pgTable(
  'landing_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // Kept when the page is deleted, so reports still add up
    landingPageId: uuid('landing_page_id').references(() => landingPages.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    // The browser's event id for Purchase, so server-side and pixel events deduplicate
    eventId: text('event_id'),
    attribution: jsonb('attribution').$type<LandingAttribution>().notNull().default({}),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('landing_orders_order_idx').on(t.orderId),
    index('landing_orders_page_idx').on(t.landingPageId, t.createdAt),
    index('landing_orders_event_idx').on(t.shopId, t.eventId),
  ],
)

export type LandingOrder = typeof landingOrders.$inferSelect
