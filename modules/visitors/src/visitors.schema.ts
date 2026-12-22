// First-party visitor analytics. Raw hits are kept for a configurable number of days (visitor_settings.retention_days,
// default 30); visitor_daily keeps the per-day rollups for good. No cookies: the browser keeps an anonymous visitor id in
// localStorage and a session id in sessionStorage, and nothing here is shared with a third party.
import { bigint, boolean, date, index, integer, pgTable, primaryKey, real, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'

export const visitorHits = pgTable(
  'visitor_hits',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
    /** 'pv' page view or 'ev' custom event (window.softoTrack) */
    kind: text('kind').notNull().default('pv'),
    event: text('event'),
    /** Event value in minor units (paisa / cents), when the event carries one */
    value: bigint('value', { mode: 'number' }),
    visitorId: text('visitor_id').notNull(),
    sessionId: text('session_id').notNull(),
    path: text('path').notNull(),
    title: text('title'),
    referrer: text('referrer'),
    refHost: text('ref_host'),
    source: text('source').notNull().default('Direct'),
    medium: text('medium'),
    campaign: text('campaign'),
    term: text('term'),
    content: text('content'),
    /** fbclid / ttclid / gclid ... with its name: "fbclid:IwAR..." */
    clickId: text('click_id'),
    /** Stored masked when the shop turned masking on */
    ip: text('ip'),
    country: text('country'),
    region: text('region'),
    city: text('city'),
    lat: real('lat'),
    lon: real('lon'),
    device: text('device'),
    os: text('os'),
    browser: text('browser'),
    screenW: smallint('screen_w'),
    screenH: smallint('screen_h'),
    lang: text('lang'),
    /** The storefront cart id when the visitor had one: links the visit to the order placed from that cart */
    cartId: uuid('cart_id'),
  },
  (t) => [
    index('visitor_hits_shop_ts_idx').on(t.shopId, t.ts),
    index('visitor_hits_shop_visitor_idx').on(t.shopId, t.visitorId, t.ts),
    index('visitor_hits_cart_idx').on(t.cartId),
  ],
)
export type VisitorHit = typeof visitorHits.$inferSelect
export type NewVisitorHit = typeof visitorHits.$inferInsert

/** Per-day rollup by dimension. dim '' key '' is the day's total; other dims: page, source, campaign, country, device, browser, os */
export const visitorDaily = pgTable(
  'visitor_daily',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    dim: text('dim').notNull(),
    key: text('key').notNull(),
    pageviews: integer('pageviews').notNull().default(0),
    visitors: integer('visitors').notNull().default(0),
    sessions: integer('sessions').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.day, t.dim, t.key] })],
)

export const visitorSettings = pgTable('visitor_settings', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  /** Store and show only the network part of each IP (x.y.z.0) */
  maskIp: boolean('mask_ip').notNull().default(false),
  retentionDays: integer('retention_days').notNull().default(30),
  /** IANA timezone the daily rollups are cut in */
  timezone: text('timezone').notNull().default('Asia/Dhaka'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})
export type VisitorSettings = typeof visitorSettings.$inferSelect

/** An order linked to the visit that produced it (through the cart id the tracker sent) */
export const visitorConversions = pgTable(
  'visitor_conversions',
  {
    orderId: uuid('order_id').primaryKey(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    visitorId: text('visitor_id').notNull(),
    sessionId: text('session_id').notNull(),
    source: text('source').notNull(),
    campaign: text('campaign'),
    totalCents: bigint('total_cents', { mode: 'number' }),
    currency: text('currency'),
    orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('visitor_conversions_shop_idx').on(t.shopId, t.orderedAt)],
)
