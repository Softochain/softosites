// Tables of the SoftoChain platform layer (PLAN items A1-A6). Core's `shops` table is untouched: a shop is "managed by
// SoftoChain" when it has a row in softochain_shops, and every other shop (single mode, the default shop) is unaffected.
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { shops, user } from '@shopnex/core/schema'

export const SHOP_STATUSES = ['trial', 'active', 'suspended', 'expired', 'deleted'] as const
export type ShopStatus = (typeof SHOP_STATUSES)[number]
export const SHOP_KINDS = ['store', 'business', 'portfolio', 'wordpress'] as const
export type ShopKind = (typeof SHOP_KINDS)[number]
/** What the customer says the site is for. Only `ecommerce` switches the shop features on by default. */
export const SHOP_CATEGORIES = ['ecommerce', 'business', 'portfolio', 'blog', 'restaurant', 'education', 'nonprofit', 'other'] as const
export type ShopCategory = (typeof SHOP_CATEGORIES)[number]
/** Switchable features of a shop. Today only ecommerce (products, orders, cart and checkout, customers, payments, shipping...). */
export const FEATURES = ['ecommerce'] as const
export type Feature = (typeof FEATURES)[number]
export type FeatureFlags = Partial<Record<Feature, boolean>>
export const PLANS = ['none', 'business', 'store', 'store_pro'] as const
export type Plan = (typeof PLANS)[number]

export const softochainShops = pgTable(
  'softochain_shops',
  {
    shopId: text('shop_id')
      .primaryKey()
      .references(() => shops.id, { onDelete: 'cascade' }),
    /** FOSSBilling project number; the preview slug is p<projectNo> */
    projectNo: integer('project_no'),
    kind: text('kind').notNull().default('store'),
    /** Site category chosen at creation; decides the default of the ecommerce feature */
    category: text('category').notNull().default('ecommerce'),
    /** The owner's choice per feature (absent = follow the category). Turning ecommerce off never deletes data. */
    features: jsonb('features').$type<FeatureFlags>().notNull().default({}),
    /** The platform admin's choice per feature; wins over the owner's and over the category */
    featureOverrides: jsonb('feature_overrides').$type<FeatureFlags>().notNull().default({}),
    status: text('status').notNull().default('trial'),
    plan: text('plan').notNull().default('none'),
    prompt: text('prompt'),
    trialEndsAt: timestamp('trial_ends_at'),
    activatedAt: timestamp('activated_at'),
    suspendedAt: timestamp('suspended_at'),
    terminatedAt: timestamp('terminated_at'),
    /** After a terminate: when ShopNex may purge the data (30 days) */
    purgeAfter: timestamp('purge_after'),
    /** FOSSBilling client reference ("fb_client_17"); the person is the shop's owner member */
    ownerRef: text('owner_ref'),
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'set null' }),
    orderId: integer('order_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('softochain_shops_project_no_idx').on(t.projectNo),
    // L5: the sweeper's scans (ended trials, unpaid previews past their grace period, terminated shops due for purge)
    index('softochain_shops_status_trial_ends_idx').on(t.status, t.trialEndsAt),
    index('softochain_shops_status_purge_after_idx').on(t.status, t.purgeAfter),
  ],
)
export type SoftochainShop = typeof softochainShops.$inferSelect

// Which ShopNex user a FOSSBilling client is (C1). A user is only ever reached through the ref that created it here, never by
// email alone: a pre-existing ShopNex user with the same email is refused, so registering a billing account with someone
// else's email cannot sign in as them.
export const softochainIdentities = pgTable('softochain_identities', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  /** FOSSBilling client reference ("fb_client_17"); one user per ref */
  ownerRef: text('owner_ref').notNull().unique(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// AI builds and edits per shop and day (C5 reads and writes them; the plan's daily cap is checked against them)
export const softochainUsage = pgTable(
  'softochain_usage',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    /** YYYY-MM-DD, UTC */
    day: text('day').notNull(),
    aiBuilds: integer('ai_builds').notNull().default(0),
    aiEdits: integer('ai_edits').notNull().default(0),
    /** Tokens the shop's AI runs used that day, for cost per shop */
    aiInputTokens: integer('ai_input_tokens').notNull().default(0),
    aiOutputTokens: integer('ai_output_tokens').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.day] }),
    // L5: pruning old days without a full scan
    index('softochain_usage_day_idx').on(t.day),
  ],
)

// Replay protection for signed provisioning calls: a nonce is refused for 10 minutes after first use
export const softochainNonces = pgTable('softochain_nonces', {
  nonce: text('nonce').primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
})

// Idempotency-Key of a POST/DELETE: the first response is replayed for 24 hours
export const softochainIdempotency = pgTable('softochain_idempotency', {
  key: text('key').primaryKey(),
  requestHash: text('request_hash').notNull(),
  status: integer('status').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// One-time SSO tokens (jti) until their expiry
export const softochainSsoTokens = pgTable('softochain_sso_tokens', {
  jti: text('jti').primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
})

export const SITE_BUILD_STATUSES = ['queued', 'running', 'succeeded', 'fallback', 'failed'] as const
export type SiteBuildStatus = (typeof SITE_BUILD_STATUSES)[number]

// The AI site builder's job per shop (site-build.ts): the customer's description turned into the preview's design, home
// page, About page, menu, SEO and (for a store) draft products. One row per shop, so a preview is built once however
// often the create is retried. `fallback`: the AI couldn't answer and the category's ready-made template was used.
export const softochainSiteBuilds = pgTable(
  'softochain_site_builds',
  {
    shopId: text('shop_id')
      .primaryKey()
      .references(() => shops.id, { onDelete: 'cascade' }),
    status: text('status').$type<SiteBuildStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    /** The ai_generations row of the answer that was used */
    generationId: text('generation_id'),
    /** Why the AI wasn't used (shown to the platform admin, not the customer) */
    error: text('error'),
    /** What was made: the theme copy, the products and the page, for support */
    result: jsonb('result').$type<Record<string, unknown>>(),
    startedAt: timestamp('started_at'),
    finishedAt: timestamp('finished_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('softochain_site_builds_status_idx').on(t.status, t.updatedAt)],
)
export type SoftochainSiteBuild = typeof softochainSiteBuilds.$inferSelect

// The chat builder (builder.ts): one row per message in the customer's conversation with the AI site builder. An assistant
// row keeps the theme document before and after its change, so any step can be restored (undo / version history).
export const BUILDER_TURN_STATUSES = ['ok', 'failed'] as const
export type BuilderTurnStatus = (typeof BUILDER_TURN_STATUSES)[number]
export const softochainBuilderTurns = pgTable(
  'softochain_builder_turns',
  {
    id: text('id').primaryKey(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    text: text('text').notNull(),
    status: text('status').$type<BuilderTurnStatus>().notNull().default('ok'),
    /** build: the first message made the site; edit: a later change */
    kind: text('kind').$type<'build' | 'edit'>(),
    /** Image URLs the customer attached (logo, photos), already uploaded to the shop's files */
    attachments: jsonb('attachments').$type<string[]>(),
    /** The theme copy the change was written to, and its draft before and after */
    themeCopyId: text('theme_copy_id'),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('softochain_builder_turns_shop_idx').on(t.shopId, t.createdAt)],
)
export type SoftochainBuilderTurn = typeof softochainBuilderTurns.$inferSelect
