// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// The shop's theme library (Online store → Themes). Each row is one copy of a theme the merchant can
// customize: the editor saves the draft, publishing copies it to `published` and makes the copy the live
// one, which is what storefronts render. A shop has at most one live copy; the rest are unpublished. The document format belongs to
// the Storefront API (ThemeDocument in @shopnex/storefront-sdk/theme); it's validated there, not here.
// `files` are the copy's published code edits (Online store → Themes → Edit code): Liquid files that replace
// the theme's own or add snippets. Their draft is not here but in entity_drafts (type "theme_code"), and is
// published on its own, apart from the document's.
import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'

export type ThemeRole = 'live' | 'unpublished'

type ThemeSettings = Record<string, string | number | boolean | null>
export interface StoredThemeDocument {
  preset?: string
  settings: ThemeSettings
  pages: Record<
    string,
    {
      sections: {
        id: string
        type: string
        disabled?: boolean
        settings: ThemeSettings
        blocks?: { id: string; type: string; disabled?: boolean; settings: ThemeSettings }[]
      }[]
    }
  >
}

export const shopThemes = pgTable(
  'shop_themes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // The theme's own id (ThemeDefinition.id, e.g. "maison"); several copies can share it
    themeId: text('theme_id').notNull(),
    // The merchant's name for this copy
    name: text('name').notNull(),
    // Added from the Theme Store: the marketplace theme style it started from (no FK: the copy stays when the
    // style is delisted)
    marketplaceThemeId: uuid('marketplace_theme_id'),
    role: text('role').$type<ThemeRole>().notNull().default('unpublished'),
    draft: jsonb('draft').$type<StoredThemeDocument>().notNull(),
    // Null until first published (a live copy then shows the theme's defaults)
    published: jsonb('published').$type<StoredThemeDocument>(),
    publishedAt: timestamp('published_at'),
    // Edited Liquid by path in the theme ("snippets/header.liquid" → source)
    files: jsonb('files').$type<Record<string, string>>().notNull().default({}),
    // Bumped when files are published, so storefronts know when to reload them
    filesVersion: integer('files_version').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('shop_themes_shop_idx').on(t.shopId),
    uniqueIndex('shop_themes_live_idx')
      .on(t.shopId)
      .where(sql`${t.role} = 'live'`),
  ],
)

export type ShopTheme = typeof shopThemes.$inferSelect

// Every publish of a copy keeps what went live, so the editor can bring an older version back (into the draft: it goes
// live again only when published). The newest THEME_VERSIONS_KEPT per copy are kept.
export const shopThemeVersions = pgTable(
  'shop_theme_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    copyId: uuid('copy_id')
      .notNull()
      .references(() => shopThemes.id, { onDelete: 'cascade' }),
    document: jsonb('document').$type<StoredThemeDocument>().notNull(),
    publishedAt: timestamp('published_at').notNull().defaultNow(),
  },
  (t) => [index('shop_theme_versions_copy_idx').on(t.copyId, t.publishedAt)],
)

export type ShopThemeVersion = typeof shopThemeVersions.$inferSelect

export type TemplateResource = 'product' | 'collection' | 'page' | 'blog'

// Which alternate template a product, collection, page or blog renders with (Shopify's template suffix): the id of a
// page of the theme document, e.g. "product-offer". Not per copy: a theme without that template uses its default one.
export const shopTemplateAssignments = pgTable(
  'shop_template_assignments',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type').$type<TemplateResource>().notNull(),
    // The product's, collection's, page's or blog's id
    resourceId: text('resource_id').notNull(),
    template: text('template').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.resourceType, t.resourceId] }),
    index('shop_template_assignments_template_idx').on(t.shopId, t.template),
  ],
)

export type ShopTemplateAssignment = typeof shopTemplateAssignments.$inferSelect

type StoredSection = StoredThemeDocument['pages'][string]['sections'][number]

// Sections the merchant saved to reuse (the editor's "Saved" tab): a section with its settings and blocks, for the theme
// it was made in (section types are a theme's own, except the shared library's, which every theme has).
export const shopSavedSections = pgTable(
  'shop_saved_sections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // ThemeDefinition.id it was saved from
    themeId: text('theme_id').notNull(),
    name: text('name').notNull(),
    section: jsonb('section').$type<StoredSection>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('shop_saved_sections_shop_idx').on(t.shopId, t.themeId)],
)

export type ShopSavedSection = typeof shopSavedSections.$inferSelect

// The Theme Store: theme styles synced from the connected marketplace (CatalogTheme in
// @shopnex/marketplace-sdk), for every shop. A style is a document for a theme storefronts include; adding one
// creates a shop_themes copy. Read-only here (the vendor edits it on the marketplace); styles gone from the
// catalog are deleted.
export const marketplaceThemes = pgTable('marketplace_themes', {
  // The style's id on the marketplace
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  tagline: text('tagline').notNull(),
  description: text('description'),
  developerName: text('developer_name').notNull(),
  // The theme it styles (ThemeDefinition.id)
  baseThemeId: text('base_theme_id').notNull(),
  screenshotUrl: text('screenshot_url'),
  // Validated at sync; `code` settings are dropped when a shop adds it
  document: jsonb('document').$type<StoredThemeDocument>().notNull(),
  listingUrl: text('listing_url').notNull(),
  // The marketplace's last change
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
})

export type MarketplaceTheme = typeof marketplaceThemes.$inferSelect
export type NewMarketplaceTheme = typeof marketplaceThemes.$inferInsert
