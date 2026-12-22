// Blog (admin: Online store → Blog): categories group posts, posts carry tags, an author name and their own search
// engine fields. Business logic only; every query is scoped by shopId. Bodies are sanitized on write, since storefronts
// render them as is. A post is a draft without a publish date, scheduled with one in the future, live otherwise.
import { and, arrayContains, asc, desc, eq, inArray, isNotNull, lte, type SQL } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { sanitizeHtml, slugify } from '@shopnex/catalog'
import { ContentError } from './content.errors'
import { blogCategories, blogPosts, type BlogCategory, type BlogPost } from './content.schema'

/** Tags a post keeps at most */
export const MAX_TAGS = 30

export interface CategoryInput {
  title: string
  /** Generated from the title when omitted */
  handle?: string
  description?: string
  seo?: { title?: string | null; description?: string | null }
}

export interface PostInput {
  title: string
  /** Generated from the title when omitted */
  handle?: string
  bodyHtml?: string
  /** Plain text for lists and the meta description */
  excerpt?: string
  imageUrl?: string | null
  imageAlt?: string | null
  authorName?: string | null
  /** A category of this shop, or null for none */
  categoryId?: string | null
  tags?: string[]
  seo?: { title?: string | null; description?: string | null }
  /** false = draft. true without a date: live now (a live post keeps its date) */
  published?: boolean
  /** When it goes live: a future date schedules it, null makes it a draft. Wins over `published: true`. */
  publishedAt?: Date | null
}

/** A post as storefronts read it: with its category's handle and title */
export type PublishedPost = BlogPost & { category: Pick<BlogCategory, 'id' | 'handle' | 'title'> | null }

/** Lowercase, trimmed, inner spaces collapsed, no empty ones or repeats; the first MAX_TAGS */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  for (const tag of tags) {
    const clean = tag.trim().replace(/\s+/g, ' ').toLowerCase()
    if (clean) seen.add(clean)
    if (seen.size === MAX_TAGS) break
  }
  return [...seen]
}

// ── categories ────────────────────────────────────────────────────────────────

export async function listCategories(shopId: string, conn: Conn) {
  return conn
    .select()
    .from(blogCategories)
    .where(eq(blogCategories.shopId, shopId))
    .orderBy(asc(blogCategories.title), asc(blogCategories.createdAt))
}

export async function getCategory(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(blogCategories)
    .where(and(eq(blogCategories.shopId, shopId), eq(blogCategories.id, id)))
  return row ?? null
}

export async function getCategoryByHandle(shopId: string, handle: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(blogCategories)
    .where(and(eq(blogCategories.shopId, shopId), eq(blogCategories.handle, handle)))
  return row ?? null
}

async function assertCategoryHandleFree(conn: Conn, shopId: string, handle: string, exceptId?: string) {
  const existing = await getCategoryByHandle(shopId, handle, conn)
  if (existing && existing.id !== exceptId) {
    throw new ContentError('HANDLE_TAKEN', `Handle "${handle}" is already used by another blog category`)
  }
}

/** "news", then "news-2"… */
async function freeHandle(title: string, fallback: string, taken: (handle: string) => Promise<boolean>) {
  const base = slugify(title, fallback)
  for (let n = 1; ; n++) {
    const handle = n === 1 ? base : `${base}-${String(n)}`
    if (!(await taken(handle))) return handle
  }
}

const categoryFields = (input: Partial<CategoryInput>) => ({
  ...(input.title !== undefined && { title: input.title }),
  ...(input.description !== undefined && { description: input.description }),
  ...(input.seo?.title !== undefined && { seoTitle: input.seo.title }),
  ...(input.seo?.description !== undefined && { seoDescription: input.seo.description }),
})

export async function createCategory(shopId: string, input: CategoryInput, conn: Conn) {
  return conn.transaction(async (tx) => {
    let handle = input.handle
    if (handle) await assertCategoryHandleFree(tx, shopId, handle)
    else handle = await freeHandle(input.title, 'blog', async (h) => !!(await getCategoryByHandle(shopId, h, tx)))
    const [row] = await tx
      .insert(blogCategories)
      .values({ shopId, handle, title: input.title, ...categoryFields(input) })
      .returning()
    if (!row) throw new Error('The blog category was not saved')
    return row
  })
}

/** Null when the category isn't in this shop */
export async function updateCategory(shopId: string, id: string, patch: Partial<CategoryInput>, conn: Conn) {
  return conn.transaction(async (tx) => {
    const current = await getCategory(shopId, id, tx)
    if (!current) return null
    if (patch.handle !== undefined) await assertCategoryHandleFree(tx, shopId, patch.handle, id)
    const [row] = await tx
      .update(blogCategories)
      .set({
        ...categoryFields(patch),
        ...(patch.handle !== undefined && { handle: patch.handle }),
        updatedAt: new Date(),
      })
      .where(eq(blogCategories.id, id))
      .returning()
    if (!row) throw new Error('The blog category was not saved')
    return row
  })
}

/** Its posts stay, without a category (the foreign key sets it null) */
export async function removeCategory(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(blogCategories)
    .where(and(eq(blogCategories.shopId, shopId), eq(blogCategories.id, id)))
    .returning()
  return row ?? null
}

export async function removeCategories(shopId: string, ids: string[], conn: Conn) {
  if (!ids.length) return 0
  const deleted = await conn
    .delete(blogCategories)
    .where(and(eq(blogCategories.shopId, shopId), inArray(blogCategories.id, ids)))
    .returning({ id: blogCategories.id })
  return deleted.length
}

// ── posts (admin) ─────────────────────────────────────────────────────────────

/** Newest first */
export async function list(shopId: string, conn: Conn) {
  return conn
    .select()
    .from(blogPosts)
    .where(eq(blogPosts.shopId, shopId))
    .orderBy(desc(blogPosts.createdAt), desc(blogPosts.id))
}

export async function getById(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(blogPosts)
    .where(and(eq(blogPosts.shopId, shopId), eq(blogPosts.id, id)))
  return row ?? null
}

async function getByHandle(shopId: string, handle: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(blogPosts)
    .where(and(eq(blogPosts.shopId, shopId), eq(blogPosts.handle, handle)))
  return row ?? null
}

async function assertHandleFree(conn: Conn, shopId: string, handle: string, exceptId?: string) {
  const existing = await getByHandle(shopId, handle, conn)
  if (existing && existing.id !== exceptId) {
    throw new ContentError('HANDLE_TAKEN', `Handle "${handle}" is already used by another blog post`)
  }
}

async function assertCategory(conn: Conn, shopId: string, categoryId: string | null | undefined) {
  if (!categoryId) return
  if (!(await getCategory(shopId, categoryId, conn))) {
    throw new ContentError('RESOURCE_NOT_FOUND', 'That blog category does not exist')
  }
}

const postFields = (input: Partial<PostInput>) => ({
  ...(input.title !== undefined && { title: input.title }),
  ...(input.bodyHtml !== undefined && { bodyHtml: sanitizeHtml(input.bodyHtml) }),
  ...(input.excerpt !== undefined && { excerpt: input.excerpt.trim() }),
  ...(input.imageUrl !== undefined && { imageUrl: input.imageUrl || null }),
  ...(input.imageAlt !== undefined && { imageAlt: input.imageAlt || null }),
  ...(input.authorName !== undefined && { authorName: input.authorName?.trim() || null }),
  ...(input.categoryId !== undefined && { categoryId: input.categoryId || null }),
  ...(input.tags !== undefined && { tags: normalizeTags(input.tags) }),
  ...(input.seo?.title !== undefined && { seoTitle: input.seo.title }),
  ...(input.seo?.description !== undefined && { seoDescription: input.seo.description }),
})

/** The publish date a create or update leaves, from `published` / `publishedAt` and the current one */
function publishDate(input: Partial<PostInput>, current: Date | null, creating: boolean): Date | null {
  if (input.published === false) return null
  if (input.publishedAt !== undefined) return input.publishedAt
  if (input.published === true) return current ?? new Date()
  return creating ? new Date() : current
}

export async function create(shopId: string, input: PostInput, conn: Conn) {
  return conn.transaction(async (tx) => {
    await assertCategory(tx, shopId, input.categoryId)
    let handle = input.handle
    if (handle) await assertHandleFree(tx, shopId, handle)
    else handle = await freeHandle(input.title, 'post', async (h) => !!(await getByHandle(shopId, h, tx)))
    const [row] = await tx
      .insert(blogPosts)
      .values({
        shopId,
        handle,
        title: input.title,
        ...postFields(input),
        publishedAt: publishDate(input, null, true),
      })
      .returning()
    if (!row) throw new Error('The blog post was not saved')
    return row
  })
}

/** Null when the post isn't in this shop. Publishing a live post keeps its first publish date. */
export async function update(shopId: string, id: string, patch: Partial<PostInput>, conn: Conn) {
  return conn.transaction(async (tx) => {
    const current = await getById(shopId, id, tx)
    if (!current) return null
    await assertCategory(tx, shopId, patch.categoryId)
    if (patch.handle !== undefined) await assertHandleFree(tx, shopId, patch.handle, id)
    const [row] = await tx
      .update(blogPosts)
      .set({
        ...postFields(patch),
        ...(patch.handle !== undefined && { handle: patch.handle }),
        publishedAt: publishDate(patch, current.publishedAt, false),
        updatedAt: new Date(),
      })
      .where(eq(blogPosts.id, id))
      .returning()
    if (!row) throw new Error('The blog post was not saved')
    return row
  })
}

export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(blogPosts)
    .where(and(eq(blogPosts.shopId, shopId), eq(blogPosts.id, id)))
    .returning()
  return row ?? null
}

export async function removeMany(shopId: string, ids: string[], conn: Conn) {
  if (!ids.length) return 0
  const deleted = await conn
    .delete(blogPosts)
    .where(and(eq(blogPosts.shopId, shopId), inArray(blogPosts.id, ids)))
    .returning({ id: blogPosts.id })
  return deleted.length
}

// ── posts (storefront) ────────────────────────────────────────────────────────

const visible = (shopId: string) =>
  and(eq(blogPosts.shopId, shopId), isNotNull(blogPosts.publishedAt), lte(blogPosts.publishedAt, new Date()))

const withCategory = (conn: Conn) =>
  conn
    .select({
      post: blogPosts,
      category: { id: blogCategories.id, handle: blogCategories.handle, title: blogCategories.title },
    })
    .from(blogPosts)
    .leftJoin(blogCategories, eq(blogCategories.id, blogPosts.categoryId))

const flatten = (rows: { post: BlogPost; category: PublishedPost['category'] }[]): PublishedPost[] =>
  rows.map((r) => ({ ...r.post, category: r.category?.id ? r.category : null }))

export interface PublishedFilter {
  limit: number
  offset: number
  /** Only the posts of the category with this handle (none when there's no such category) */
  category?: string
  /** Only the posts with this tag (any case) */
  tag?: string
}

/** For storefronts: live posts, newest first */
export async function listPublished(shopId: string, opts: PublishedFilter, conn: Conn) {
  const where: (SQL | undefined)[] = [visible(shopId)]
  if (opts.category !== undefined) where.push(eq(blogCategories.handle, opts.category))
  if (opts.tag !== undefined) where.push(arrayContains(blogPosts.tags, [opts.tag.trim().toLowerCase()]))
  const rows = await withCategory(conn)
    .where(and(...where))
    .orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id))
    .limit(opts.limit)
    .offset(opts.offset)
  return flatten(rows)
}

/** For storefronts: null when there's no such post or it isn't live */
export async function getPublishedByHandle(shopId: string, handle: string, conn: Conn) {
  const rows = await withCategory(conn).where(and(visible(shopId), eq(blogPosts.handle, handle)))
  return flatten(rows)[0] ?? null
}

/** For the sitemap and feeds: every live post's handle and dates, newest first */
export async function allPublished(shopId: string, conn: Conn, limit = 50_000) {
  return conn
    .select({
      id: blogPosts.id,
      handle: blogPosts.handle,
      title: blogPosts.title,
      publishedAt: blogPosts.publishedAt,
      updatedAt: blogPosts.updatedAt,
    })
    .from(blogPosts)
    .where(visible(shopId))
    .orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id))
    .limit(limit)
}
