// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Discount codes and tax rates. Modeled on Shopify's basic code discounts (amount off the order,
// or free shipping) and manual tax rates per country / province.
import { sql } from 'drizzle-orm'
import { boolean, check, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'
import type { BuyXGetY } from './discount-engine'

// percentage: `value` is a whole percent (1–100) off; fixed_amount: `value` minor units off (the order, or each unit when
// scoped to products); free_shipping: shipping costs nothing (`value` unused, 0); buy_x_get_y: see `buyXGetY`
export const DISCOUNT_TYPES = ['percentage', 'fixed_amount', 'free_shipping', 'buy_x_get_y'] as const
export type DiscountType = (typeof DISCOUNT_TYPES)[number]

// code: the buyer types it; automatic: applies by itself when the cart qualifies
export const DISCOUNT_METHODS = ['code', 'automatic'] as const
export type DiscountMethod = (typeof DISCOUNT_METHODS)[number]

export const DISCOUNT_SCOPES = ['all', 'products', 'collections'] as const
export type DiscountScope = (typeof DISCOUNT_SCOPES)[number]

export const discounts = pgTable(
  'discounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    method: text('method').$type<DiscountMethod>().notNull().default('code'),
    // What buyers type at checkout; matched case-insensitively. Null for automatic discounts.
    code: text('code'),
    // The name staff and buyers see (cart, order); the code when blank
    title: text('title'),
    type: text('type').$type<DiscountType>().notNull(),
    value: integer('value').notNull().default(0),
    // What the discount applies to: everything, chosen products, or the products of chosen collections
    appliesTo: text('applies_to').$type<DiscountScope>().notNull().default('all'),
    productIds: uuid('product_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    collectionIds: uuid('collection_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    // Only applies when the order subtotal (of the items in scope) is at least this. Null = any subtotal.
    minSubtotalCents: integer('min_subtotal_cents'),
    // Only applies with at least this many units (in scope). Null = any quantity.
    minQuantity: integer('min_quantity'),
    // Buy X get Y: set when type is buy_x_get_y
    buyXGetY: jsonb('buy_x_get_y').$type<BuyXGetY>(),
    // Free shipping only: the countries it covers (ISO codes). Empty = every country.
    countryCodes: text('country_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // Total number of orders that can use it. Null = unlimited.
    usageLimit: integer('usage_limit'),
    usageCount: integer('usage_count').notNull().default(0),
    // Uses per customer. Null = unlimited (oncePerCustomer is the same as 1).
    usageLimitPerCustomer: integer('usage_limit_per_customer'),
    oncePerCustomer: boolean('once_per_customer').notNull().default(false),
    // Which kinds of discount it may stack with (it and the other must both allow it)
    combinesWithProduct: boolean('combines_with_product').notNull().default(false),
    combinesWithOrder: boolean('combines_with_order').notNull().default(false),
    combinesWithShipping: boolean('combines_with_shipping').notNull().default(false),
    active: boolean('active').notNull().default(true),
    // Null = no start / end date
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('discounts_shop_code_idx').on(t.shopId, sql`lower(${t.code})`),
    check('discounts_code_for_code_method', sql`${t.method} <> 'code' or ${t.code} is not null`),
  ],
)

// The rate for the buyer's shipping address: a province-specific rate wins over the country-wide one
// (enter combined rates, e.g. 13% HST, as one rate).
export const taxRates = pgTable(
  'tax_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    /** ISO 3166-1 alpha-2, e.g. "DE" */
    countryCode: text('country_code').notNull(),
    // Free text matched case-insensitively against the address's province. Null = the whole country.
    province: text('province'),
    // Shown to buyers and on orders, e.g. "VAT"
    name: text('name').notNull(),
    // Percent, e.g. 8.875
    ratePercent: numeric('rate_percent', { precision: 7, scale: 4, mode: 'number' }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tax_rates_shop_region_idx').on(t.shopId, t.countryCode, sql`coalesce(lower(${t.province}), '')`),
  ],
)

export type Discount = typeof discounts.$inferSelect
export type NewDiscount = typeof discounts.$inferInsert
export type TaxRate = typeof taxRates.$inferSelect
