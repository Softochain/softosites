// Theme library storage (admin: Online store → Themes). Every query is scoped by shopId.
// Documents are validated by the API layer (ThemeDocument in @shopnex/storefront-sdk/theme); this module
// only stores them: the editor saves a copy's draft, publishing copies the draft to what storefronts see
// and makes that copy the shop's live theme (at most one). Code edits (Edit code) have their own draft and
// publish, apart from the document's (see "Code" below). Storefronts render the live copy: one with
// several themes renders its theme (`getLive`), a single-theme storefront only when it's a copy of its own.
import { and, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { applyChanges, draftJoin, draftService, entityDrafts, hasDraft } from '@shopnex/drafts'
import {
  marketplaceThemes,
  shopSavedSections,
  shopTemplateAssignments,
  shopThemeVersions,
  shopThemes,
  type TemplateResource,
  type NewMarketplaceTheme,
  type ShopSavedSection,
  type ShopTheme,
  type StoredThemeDocument,
} from './theme.schema'

const t = shopThemes

/** The entity type of a copy's code draft (entity_drafts) */
export const CODE_DRAFT = 'theme_code'

const byId = (shopId: string, id: string) => and(eq(t.shopId, shopId), eq(t.id, id))

const hasFiles = sql<boolean>`${t.files} <> '{}'::jsonb`

// Serializes the writes that decide which copy is live, so two requests can't both make one
const lockShop = (tx: Conn, shopId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shop_themes:${shopId}`}))`)

/** The library without documents, live copy first */
export async function list(shopId: string, conn: Conn) {
  return conn
    .select({
      id: t.id,
      themeId: t.themeId,
      name: t.name,
      role: t.role,
      marketplaceThemeId: t.marketplaceThemeId,
      publishedAt: t.publishedAt,
      // jsonb equality ignores key order
      unpublishedChanges: sql<boolean>`${t.draft} is distinct from ${t.published} or ${hasDraft}`,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })
    .from(t)
    .leftJoin(entityDrafts, draftJoin(CODE_DRAFT, t.shopId, t.id))
    .where(eq(t.shopId, shopId))
    .orderBy(sql`${t.role} = 'live' desc`, desc(t.updatedAt))
}

export async function get(shopId: string, id: string, conn: Conn) {
  const [row] = await conn.select().from(t).where(byId(shopId, id))
  return row ?? null
}

/** For storefronts: the live copy's theme and what it published (null until then). Null without themes. */
export async function getLive(shopId: string, conn: Conn) {
  const [row] = await conn
    .select({ id: t.id, themeId: t.themeId, published: t.published, filesVersion: t.filesVersion, hasFiles })
    .from(t)
    .where(and(eq(t.shopId, shopId), eq(t.role, 'live')))
  return row ?? null
}

interface NewTheme {
  themeId: string
  name: string
  draft: StoredThemeDocument
  marketplaceThemeId?: string
}

// The shop's first theme goes live right away (it shows the theme's defaults until published)
async function insert(tx: Conn, shopId: string, theme: NewTheme) {
  const [live] = await tx
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.shopId, shopId), eq(t.role, 'live')))
  const [row] = await tx
    .insert(t)
    .values({ shopId, ...theme, role: live ? 'unpublished' : 'live' })
    .returning()
  if (!row) throw new Error('The theme was not saved')
  return row
}

export async function create(shopId: string, theme: NewTheme, conn: Conn) {
  return conn.transaction(async (tx) => {
    await lockShop(tx, shopId)
    return insert(tx, shopId, theme)
  })
}

/**
 * Adds a copy of a theme when the shop has none: the storefront's default theme for a new shop (so it can
 * be customized right away), or a theme the merchant adds. Null when there already is one.
 */
export async function ensure(shopId: string, theme: NewTheme, conn: Conn) {
  return conn.transaction(async (tx) => {
    await lockShop(tx, shopId)
    const [existing] = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.shopId, shopId), eq(t.themeId, theme.themeId)))
      .limit(1)
    return existing ? null : insert(tx, shopId, theme)
  })
}

export async function saveDraft(shopId: string, id: string, draft: StoredThemeDocument, conn: Conn) {
  const [row] = await conn.update(t).set({ draft, updatedAt: new Date() }).where(byId(shopId, id)).returning()
  return row ?? null
}

// The copy's draft goes live, replacing the shop's live theme. Null when there's no such copy.
export async function publish(shopId: string, id: string, conn: Conn) {
  return conn.transaction(async (tx) => {
    await lockShop(tx, shopId)
    if (!(await get(shopId, id, tx))) return null
    await tx
      .update(t)
      .set({ role: 'unpublished', updatedAt: new Date() })
      .where(and(eq(t.shopId, shopId), eq(t.role, 'live'), ne(t.id, id)))
    const [row] = await tx
      .update(t)
      .set({ role: 'live', published: sql`${t.draft}`, publishedAt: new Date(), updatedAt: new Date() })
      .where(byId(shopId, id))
      .returning()
    if (!row?.published) return row ?? null
    // What went live, for version history; only the newest are kept
    await tx
      .insert(shopThemeVersions)
      .values({ shopId, copyId: id, document: row.published, publishedAt: row.publishedAt ?? new Date() })
    await tx.execute(sql`
      delete from ${shopThemeVersions} where ${shopThemeVersions.copyId} = ${id} and ${shopThemeVersions.id} not in (
        select ${shopThemeVersions.id} from ${shopThemeVersions} where ${shopThemeVersions.copyId} = ${id}
        order by ${shopThemeVersions.publishedAt} desc limit ${THEME_VERSIONS_KEPT}
      )`)
    return row
  })
}

/** How many published versions each copy keeps */
export const THEME_VERSIONS_KEPT = 30

/** A copy's published versions, newest first (without documents). Null when there's no such copy. */
export async function versions(shopId: string, id: string, conn: Conn) {
  if (!(await get(shopId, id, conn))) return null
  const v = shopThemeVersions
  return conn
    .select({ id: v.id, publishedAt: v.publishedAt })
    .from(v)
    .where(and(eq(v.shopId, shopId), eq(v.copyId, id)))
    .orderBy(desc(v.publishedAt))
}

/**
 * Brings a published version back into the copy's draft (the editor shows it; buyers see it once it's published).
 * Null when there's no such copy or version.
 */
export async function restoreVersion(shopId: string, id: string, versionId: string, conn: Conn) {
  const v = shopThemeVersions
  const [version] = await conn
    .select({ document: v.document })
    .from(v)
    .where(and(eq(v.shopId, shopId), eq(v.copyId, id), eq(v.id, versionId)))
  if (!version) return null
  return saveDraft(shopId, id, version.document, conn)
}

// Throws away unpublished changes (back to the published copy). Null when never published.
export async function discardDraft(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .update(t)
    .set({ draft: sql`${t.published}`, updatedAt: new Date() })
    .where(and(byId(shopId, id), sql`${t.published} is not null`))
    .returning()
  return row ?? null
}

// An unpublished copy of the draft, to try changes without touching the live theme
export async function duplicate(shopId: string, id: string, name: string | undefined, conn: Conn) {
  const source = await get(shopId, id, conn)
  if (!source) return null
  const [row] = await conn
    .insert(t)
    .values({
      shopId,
      themeId: source.themeId,
      name: name ?? `Copy of ${source.name}`,
      draft: source.draft,
      files: source.files,
    })
    .returning()
  if (!row) throw new Error('The copy was not saved')
  await draftService.copy(shopId, CODE_DRAFT, id, row.id, conn)
  return row
}

// --- Code (Edit code): the copy's Liquid files. Edits go to a draft (autosaved, read by the preview);
// publishing them writes `files`, which buyers get when the copy is live. Apart from the document's draft. ---

/** The files as the preview shows them: the copy's, with the draft over them */
export async function codeDraft(shopId: string, copy: Pick<ShopTheme, 'id' | 'files' | 'filesVersion'>, conn: Conn) {
  const { changes, rev } = await draftService.get(shopId, CODE_DRAFT, copy.id, conn)
  return {
    files: applyChanges(copy.files, changes),
    changed: Object.keys(changes),
    rev,
    // Bumps on every save and publish of either, so storefronts can tell versions of the preview apart
    version: copy.filesVersion + rev,
  }
}

/** Adds or replaces one file in the draft; a null source puts the theme's own file back (or removes a snippet). Null when there's no such copy. */
export async function saveFile(shopId: string, id: string, path: string, source: string | null, conn: Conn) {
  if (!(await get(shopId, id, conn))) return null
  return { rev: await draftService.patch(shopId, CODE_DRAFT, id, { [path]: source }, conn) }
}

/** Writes the draft to the copy's files. `published` is false when there was nothing to publish. Null when there's no such copy. */
export async function publishCode(shopId: string, id: string, expectedRev: number | undefined, conn: Conn) {
  if (!(await get(shopId, id, conn))) return null
  return draftService.publish(
    shopId,
    CODE_DRAFT,
    id,
    async (tx, changes) => {
      const [row] = await tx.select({ files: t.files }).from(t).where(byId(shopId, id)).for('update')
      if (!row) throw new Error('The theme was deleted while its code was being published')
      await tx
        .update(t)
        .set({
          files: applyChanges(row.files, changes),
          filesVersion: sql`${t.filesVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(byId(shopId, id))
    },
    { expectedRev },
    conn,
  )
}

/** Back to the published files. Null when there's no such copy. */
export async function discardCode(shopId: string, id: string, conn: Conn) {
  if (!(await get(shopId, id, conn))) return null
  return { rev: await draftService.discard(shopId, CODE_DRAFT, id, conn) }
}

export async function rename(shopId: string, id: string, name: string, conn: Conn) {
  const [row] = await conn.update(t).set({ name, updatedAt: new Date() }).where(byId(shopId, id)).returning()
  return row ?? null
}

// The live theme can't be deleted (publish another one first). Null when there's no such unpublished copy.
export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(t)
    .where(and(byId(shopId, id), ne(t.role, 'live')))
    .returning({ id: t.id })
  if (row) await draftService.remove(shopId, CODE_DRAFT, id, conn)
  return row ?? null
}

// --- Theme Store (styles synced from the marketplace by @shopnex/apps, which calls the two functions below; the same for every shop) ---

/**
 * The catalog the marketplace sync read: inserts or updates each style, and deletes the ones that are gone from it (all of them
 * when the catalog is empty). Copies shops already added stay in their libraries: they have no foreign key to a style.
 */
export async function replaceStore(rows: NewMarketplaceTheme[], conn: Conn) {
  for (const row of rows) {
    await conn.insert(marketplaceThemes).values(row).onConflictDoUpdate({ target: marketplaceThemes.id, set: row })
  }
  await conn.delete(marketplaceThemes).where(
    rows.length
      ? notInArray(
          marketplaceThemes.id,
          rows.map((r) => r.id),
        )
      : undefined,
  )
}

/** Empties the Theme Store (the marketplace was disconnected). Copies shops already added stay in their libraries. */
export async function clearStore(conn: Conn) {
  await conn.delete(marketplaceThemes)
}

const store = marketplaceThemes

/** The Theme Store's styles, without documents */
export async function listStore(conn: Conn) {
  return conn
    .select({
      id: store.id,
      name: store.name,
      tagline: store.tagline,
      description: store.description,
      developerName: store.developerName,
      baseThemeId: store.baseThemeId,
      screenshotUrl: store.screenshotUrl,
      listingUrl: store.listingUrl,
      updatedAt: store.updatedAt,
    })
    .from(store)
    .orderBy(store.name)
}

export async function getStoreTheme(id: string, conn: Conn) {
  const [row] = await conn.select().from(store).where(eq(store.id, id))
  return row ?? null
}

// ── Template assignments ──────────────────────────────────────────────────────
// Which alternate template (a page id of the theme document, e.g. `product-offer`) renders a product, collection or
// page. Shop-wide, like Shopify's template suffix: every theme that has a template page with that id uses it, the others
// fall back to the base (`activeTemplate` in @shopnex/storefront-sdk/theme).

const ta = shopTemplateAssignments

/** The template assigned to one item, null for the default */
export async function templateFor(shopId: string, resourceType: TemplateResource, resourceId: string, conn: Conn) {
  const [row] = await conn
    .select({ template: ta.template })
    .from(ta)
    .where(and(eq(ta.shopId, shopId), eq(ta.resourceType, resourceType), eq(ta.resourceId, resourceId)))
  return row?.template ?? null
}

/** The items a template is assigned to, most recently assigned first */
export async function templateAssignments(shopId: string, template: string, conn: Conn) {
  return conn
    .select({ resourceType: ta.resourceType, resourceId: ta.resourceId, updatedAt: ta.updatedAt })
    .from(ta)
    .where(and(eq(ta.shopId, shopId), eq(ta.template, template)))
    .orderBy(desc(ta.updatedAt), ta.resourceId)
}

/** Every assignment of the shop for one kind of item (the editor shows which template each uses) */
export async function templateAssignmentsOf(shopId: string, resourceType: TemplateResource, conn: Conn) {
  return conn
    .select({ resourceId: ta.resourceId, template: ta.template })
    .from(ta)
    .where(and(eq(ta.shopId, shopId), eq(ta.resourceType, resourceType)))
}

/** Assigns a template to items, or with null puts them back on the default. Returns how many changed. */
export async function assignTemplate(
  shopId: string,
  resourceType: TemplateResource,
  resourceIds: readonly string[],
  template: string | null,
  conn: Conn,
) {
  if (!resourceIds.length) return 0
  const ids = [...new Set(resourceIds)]
  if (template === null) {
    const removed = await conn
      .delete(ta)
      .where(and(eq(ta.shopId, shopId), eq(ta.resourceType, resourceType), inArray(ta.resourceId, ids)))
      .returning({ id: ta.resourceId })
    return removed.length
  }
  const rows = await conn
    .insert(ta)
    .values(ids.map((resourceId) => ({ shopId, resourceType, resourceId, template })))
    .onConflictDoUpdate({
      target: [ta.shopId, ta.resourceType, ta.resourceId],
      set: { template, updatedAt: sql`now()` },
    })
    .returning({ id: ta.resourceId })
  return rows.length
}

// ── saved sections ────────────────────────────────────────────────────────────

/** How many saved sections a shop keeps per theme */
export const MAX_SAVED_SECTIONS = 50

type SavedSectionInput = { themeId: string; name: string; section: ShopSavedSection['section'] }

/** A shop's saved sections for a theme, newest first */
export function savedSections(shopId: string, themeId: string, conn: Conn) {
  const s = shopSavedSections
  return conn
    .select()
    .from(s)
    .where(and(eq(s.shopId, shopId), eq(s.themeId, themeId)))
    .orderBy(desc(s.createdAt), desc(s.id))
}

/**
 * Keeps a section (its settings and blocks) to add again on any page of any copy of the theme. Null when the theme
 * already has MAX_SAVED_SECTIONS.
 */
export async function saveSection(shopId: string, input: SavedSectionInput, conn: Conn) {
  const s = shopSavedSections
  const [count] = await conn
    .select({ n: sql<number>`count(*)::int` })
    .from(s)
    .where(and(eq(s.shopId, shopId), eq(s.themeId, input.themeId)))
  if ((count?.n ?? 0) >= MAX_SAVED_SECTIONS) return null
  const [row] = await conn
    .insert(s)
    .values({ shopId, themeId: input.themeId, name: input.name, section: input.section })
    .returning()
  return row!
}

/** Whether there was such a saved section */
export async function deleteSavedSection(shopId: string, id: string, conn: Conn) {
  const s = shopSavedSections
  const rows = await conn
    .delete(s)
    .where(and(eq(s.shopId, shopId), eq(s.id, id)))
    .returning({ id: s.id })
  return rows.length > 0
}
