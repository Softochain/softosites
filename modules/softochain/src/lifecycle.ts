// The shop lifecycle (A1), project-number slugs (A2) and the operations behind the provisioning API (A5). Every
// function takes `conn` (the shared handle or a transaction) so a caller can run several in one transaction.
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm'
import { session } from '@shopnex/auth/schema'
import { channelService } from '@shopnex/channels'
import { seedDefaultMenu } from '@shopnex/content'
import { apiTokens, shops, type Shop } from '@shopnex/core/schema'
import { db, type Conn } from '@shopnex/db'
import { fileService, type StoredObject } from '@shopnex/files'
import { purgeStorefront } from '@shopnex/rpc'
import { isSubdomainSlug, subdomainUrl, ROOT_DOMAIN, withStorefrontUrl } from '@shopnex/tenancy'
import { shopDomains } from '@shopnex/tenancy/schema'
import { PURGE_AFTER_DAYS, previewPurgeDays, USAGE_KEEP_DAYS } from './config'
import { attachDomain } from './domains'
import { FieldError } from './errors'
import { featureView, validateCategory, type FeatureView } from './features'
import { makeOwner, resolveOwner, type OwnerInput } from './owner'
import { limitsOf, posOf } from './plans'
import { buildView, kickSiteBuild, queueSiteBuild, type SiteBuildView } from './site-build'
import {
  PLANS,
  SHOP_CATEGORIES,
  SHOP_KINDS,
  softochainShops,
  softochainUsage,
  type Plan,
  type ShopCategory,
  type ShopKind,
  type ShopStatus,
  type SoftochainShop,
} from './softochain.schema'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const PAID_PLANS = PLANS.filter((p) => p !== 'none') as Exclude<Plan, 'none'>[]
const CURRENCY = /^[A-Z]{3}$/
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/

/** The preview slug of a FOSSBilling project */
export const previewSlug = (projectNo: number) => `p${projectNo}`

/** A name a customer may choose for a live site. Reserved, malformed and preview-looking names are refused. */
export function validateSlug(slug: string): string {
  const value = slug.trim().toLowerCase()
  if (!/^[a-z0-9-]{3,40}$/.test(value)) {
    throw new FieldError('VALIDATION_FAILED', 'Use 3 to 40 letters, digits or hyphens', { slug: 'invalid' })
  }
  if (!isSubdomainSlug(value))
    throw new FieldError('VALIDATION_FAILED', 'This name is not available', { slug: 'reserved' })
  // p10234 is a project's preview address: nobody may claim it by choosing it as a name
  if (/^p\d+$/.test(value))
    throw new FieldError('VALIDATION_FAILED', 'This name is not available', { slug: 'reserved' })
  return value
}

export type CreatePreviewInput = {
  project_no: number
  kind: ShopKind
  /** What the site is for; decides whether ecommerce is on. Absent: derived from `kind` (store = ecommerce). */
  category?: string | null
  name: string
  prompt?: string | null
  language?: string
  currency?: string
  trial_hours?: number
  owner?: OwnerInput | null
}

export type ShopView = {
  shop_id: string
  slug: string
  kind: ShopKind
  category: ShopCategory
  /** Switchable features and who decided them; ecommerce routes answer only while `features.ecommerce.enabled` */
  features: FeatureView['features']
  name: string
  status: ShopStatus
  plan: Plan
  preview_url: string | null
  live_url: string | null
  trial_ends_at: string | null
  domains: { domain: string; status: 'pending' | 'verified' | 'failed'; verified_at: string | null }[]
  /** The AI site build started with the preview (A4): queued, running, succeeded, fallback (the category template was
   *  used) or failed. Null for a shop made before the builder existed. */
  build: SiteBuildView
  created_at: string
}

/** The status callers see: a trial that has ended is `expired` even before the sweeper writes it */
export function effectiveStatus(row: Pick<SoftochainShop, 'status' | 'trialEndsAt'>, now = new Date()): ShopStatus {
  if (row.status === 'trial' && row.trialEndsAt && row.trialEndsAt.getTime() <= now.getTime()) return 'expired'
  return row.status as ShopStatus
}

const iso = (d: Date | null) => (d ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : null)

export async function load(conn: Conn, shopId: string) {
  const [row] = await conn
    .select({ shop: shops, sc: softochainShops })
    .from(softochainShops)
    .innerJoin(shops, eq(shops.id, softochainShops.shopId))
    .where(eq(softochainShops.shopId, shopId))
  if (!row) throw new FieldError('NOT_FOUND', 'Shop not found')
  return row
}

export async function toView(conn: Conn, shop: Shop, sc: SoftochainShop, now = new Date()): Promise<ShopView> {
  const status = effectiveStatus(sc, now)
  const domains = await conn
    .select()
    .from(shopDomains)
    .where(eq(shopDomains.shopId, shop.id))
    .orderBy(asc(shopDomains.createdAt))
  const preview =
    sc.projectNo != null && shop.slug === previewSlug(sc.projectNo) && ROOT_DOMAIN
      ? subdomainUrl(shop.slug, ROOT_DOMAIN)
      : null
  const live = status === 'active' ? ((await withStorefrontUrl(shop, conn)).storefrontUrl ?? null) : null
  return {
    shop_id: shop.id,
    slug: shop.slug,
    kind: sc.kind as ShopKind,
    category: sc.category as ShopCategory,
    features: featureView(sc).features,
    name: shop.name,
    status,
    plan: sc.plan as Plan,
    preview_url: preview,
    live_url: live,
    trial_ends_at: iso(sc.trialEndsAt),
    domains: domains.map((d) => ({
      domain: d.domain,
      status: d.verifiedAt ? 'verified' : 'pending',
      verified_at: iso(d.verifiedAt),
    })),
    build: await buildView(conn, shop.id),
    created_at: iso(sc.createdAt)!,
  }
}

export async function getView(conn: Conn, shopId: string, now = new Date()) {
  const { shop, sc } = await load(conn, shopId)
  return toView(conn, shop, sc, now)
}

/**
 * The shop made for a FOSSBilling project number (M3). FOSSBilling uses it to reconcile a create whose answer it never
 * got (a timeout): the shop either exists under this number or it does not. NOT_FOUND when there is none.
 */
export async function getViewByProjectNo(conn: Conn, projectNo: number, now = new Date()) {
  if (!Number.isInteger(projectNo) || projectNo < 1 || projectNo > 2_000_000_000) {
    throw new FieldError('VALIDATION_FAILED', 'project_no is invalid', { project_no: 'invalid' })
  }
  const [row] = await conn
    .select({ shopId: softochainShops.shopId })
    .from(softochainShops)
    .where(eq(softochainShops.projectNo, projectNo))
  if (!row) throw new FieldError('NOT_FOUND', 'Shop not found')
  return getView(conn, row.shopId, now)
}

function validateCreate(input: CreatePreviewInput) {
  const fields: Record<string, string> = {}
  if (!Number.isInteger(input.project_no) || input.project_no < 1 || input.project_no > 2_000_000_000)
    fields.project_no = 'invalid'
  if (!SHOP_KINDS.includes(input.kind)) fields.kind = 'invalid'
  if (input.category != null && !SHOP_CATEGORIES.includes(input.category as ShopCategory)) fields.category = 'invalid'
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 100) fields.name = 'invalid'
  if (input.prompt != null && (typeof input.prompt !== 'string' || input.prompt.length > 2000))
    fields.prompt = 'too_long'
  if (input.language != null && !LANGUAGE.test(input.language)) fields.language = 'invalid'
  if (input.currency != null && !CURRENCY.test(input.currency)) fields.currency = 'invalid'
  const hours = input.trial_hours ?? 24
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) fields.trial_hours = 'invalid'
  if (input.owner) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.owner.email ?? '')) fields['owner.email'] = 'invalid'
    if (!input.owner.ref || input.owner.ref.length > 100) fields['owner.ref'] = 'invalid'
  }
  if (Object.keys(fields).length) throw new FieldError('VALIDATION_FAILED', 'Check the highlighted fields', fields)
  return { name, hours }
}

/** A preview shop: slug p<project_no>, status trial. With an owner the person becomes the shop's owner member; for a guest
 *  build there is none until `claim`. Defaults are BDT and Bangla (this platform's market), not core's USD and English. */
export async function createPreview(input: CreatePreviewInput, now = new Date()): Promise<ShopView> {
  const { name, hours } = validateCreate(input)
  const slug = previewSlug(input.project_no)
  // The person first: if that fails nothing is half made
  const ownerUser = input.owner ? await resolveOwner(input.owner) : null
  const view = await db.transaction(async (tx) => {
    const [dupProject] = await tx
      .select({ id: softochainShops.shopId })
      .from(softochainShops)
      .where(eq(softochainShops.projectNo, input.project_no))
    const [dupSlug] = await tx.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug))
    if (dupProject || dupSlug)
      throw new FieldError('CONFLICT', 'This project already has a shop', { project_no: 'taken' })
    const id = randomUUID()
    const [shop] = await tx
      .insert(shops)
      .values({ id, name, slug, currency: input.currency ?? 'BDT', language: input.language ?? 'bn' })
      .returning()
    await seedDefaultMenu(tx, id)
    await channelService.getDefault(id, tx)
    const [sc] = await tx
      .insert(softochainShops)
      .values({
        shopId: id,
        projectNo: input.project_no,
        kind: input.kind,
        category: validateCategory(input.category, input.kind),
        status: 'trial',
        plan: 'none',
        prompt: input.prompt?.trim() || null,
        trialEndsAt: new Date(now.getTime() + hours * HOUR),
        ownerRef: input.owner?.ref ?? null,
        ownerUserId: ownerUser?.id ?? null,
      })
      .returning()
    if (ownerUser) await makeOwner(tx, id, ownerUser.id)
    // A4: the AI site build, queued with the shop (so the view already shows it) and started once the shop is committed
    await queueSiteBuild(tx, id)
    return toView(tx, shop!, sc!, now)
  })
  kickSiteBuild(view.shop_id)
  return view
}

async function touch(conn: Conn, shopId: string, patch: Partial<typeof softochainShops.$inferInsert>) {
  const [sc] = await conn
    .update(softochainShops)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(softochainShops.shopId, shopId))
    .returning()
  return sc!
}

/** Attaches a guest preview to its owner. Repeating it for the same owner changes nothing; another owner is a conflict. */
export async function claim(shopId: string, owner: OwnerInput, now = new Date()): Promise<ShopView> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(owner?.email ?? '') || !owner?.ref) {
    throw new FieldError('VALIDATION_FAILED', 'Check the highlighted fields', { owner: 'invalid' })
  }
  const user = await resolveOwner(owner)
  return db.transaction(async (tx) => {
    const { shop, sc } = await load(tx, shopId)
    if (sc.ownerRef && sc.ownerRef !== owner.ref) throw new FieldError('CONFLICT', 'This shop already has an owner')
    if (sc.ownerUserId && sc.ownerUserId !== user.id) throw new FieldError('CONFLICT', 'This shop already has an owner')
    if (sc.status === 'deleted') throw new FieldError('CONFLICT', 'This shop was deleted')
    await makeOwner(tx, shopId, user.id)
    const next = await touch(tx, shopId, { ownerRef: owner.ref, ownerUserId: user.id })
    return toView(tx, shop, next, now)
  })
}

export type ActivateInput = {
  plan: string
  order_id?: number | null
  slug?: string | null
  custom_domain?: string | null
}

/** Payment received: the shop goes live on a plan. Allowed from trial or expired (a late payment revives the preview). */
export async function activate(shopId: string, input: ActivateInput, now = new Date()): Promise<ShopView> {
  if (!PAID_PLANS.includes(input.plan as never)) {
    throw new FieldError('VALIDATION_FAILED', 'Unknown plan', { plan: 'invalid' })
  }
  if (input.order_id != null && !Number.isInteger(input.order_id)) {
    throw new FieldError('VALIDATION_FAILED', 'Check the highlighted fields', { order_id: 'invalid' })
  }
  const slug = input.slug ? validateSlug(input.slug) : null
  await load(db, shopId) // 404 before anything is changed
  const view = await db.transaction(async (tx) => {
    const { shop, sc } = await load(tx, shopId)
    if (sc.status === 'suspended' || sc.status === 'deleted') {
      throw new FieldError('CONFLICT', `A ${sc.status} shop cannot be activated; unsuspend it first`)
    }
    let current = shop
    if (slug && slug !== shop.slug) {
      const [taken] = await tx.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug))
      if (taken) throw new FieldError('CONFLICT', 'This name is taken', { slug: 'taken' })
      const [renamed] = await tx.update(shops).set({ slug }).where(eq(shops.id, shopId)).returning()
      current = renamed!
    }
    const next = await touch(tx, shopId, {
      status: 'active',
      plan: input.plan,
      orderId: input.order_id ?? sc.orderId,
      activatedAt: sc.activatedAt ?? now,
      trialEndsAt: null,
      suspendedAt: null,
    })
    return toView(tx, current, next, now)
  })
  // The domain after the plan is set (a trial plan allows 0 domains, so attaching first failed with LIMIT_REACHED). Outside the
  // transaction (the tenancy service uses the shared connection). If it fails the shop stays activated and the caller's retry
  // re-runs activate, which is safe from `active`.
  purgeStorefront(shopId)
  if (!input.custom_domain) return view
  await attachDomain(shopId, input.custom_domain)
  return getView(db, shopId, now)
}

export async function suspend(shopId: string, now = new Date()): Promise<ShopView> {
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status === 'suspended') return toView(tx, shop, sc, now)
      if (sc.status === 'expired' || sc.status === 'deleted')
        throw new FieldError('CONFLICT', `A ${sc.status} shop cannot be suspended`)
      return toView(tx, shop, await touch(tx, shopId, { status: 'suspended', suspendedAt: now }), now)
    })
    .finally(() => purgeStorefront(shopId))
}

/** Back to what it was: active when it had been paid for, else its trial (or expired when the trial has run out meanwhile) */
export async function unsuspend(shopId: string, now = new Date()): Promise<ShopView> {
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status === 'active' || sc.status === 'trial') return toView(tx, shop, sc, now)
      if (sc.status !== 'suspended') throw new FieldError('CONFLICT', `A ${sc.status} shop cannot be unsuspended`)
      const status: ShopStatus = sc.activatedAt
        ? 'active'
        : sc.trialEndsAt && sc.trialEndsAt.getTime() > now.getTime()
          ? 'trial'
          : 'expired'
      return toView(tx, shop, await touch(tx, shopId, { status, suspendedAt: null }), now)
    })
    .finally(() => purgeStorefront(shopId))
}

/**
 * Soft delete: the storefront goes away, the data stays PURGE_AFTER_DAYS days. The admin and the token API refuse the shop
 * (status-gate.ts); as well, its API tokens are revoked and the staff sessions working in it are signed out (H4).
 */
export async function terminate(shopId: string, now = new Date()): Promise<ShopView> {
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status === 'deleted') return toView(tx, shop, sc, now)
      const next = await touch(tx, shopId, {
        status: 'deleted',
        terminatedAt: now,
        purgeAfter: new Date(now.getTime() + PURGE_AFTER_DAYS * DAY),
      })
      await revokeAccess(tx, shopId, now)
      return toView(tx, shop, next, now)
    })
    .finally(() => purgeStorefront(shopId))
}

/**
 * Undoes a termination while the data is still there (M4: FOSSBilling uncancelled the order). The shop goes back to
 * active when it had been paid for, else to its trial (or expired when the trial has run out). Tokens and sessions
 * revoked at termination stay revoked. Restoring a shop that is not deleted changes nothing; a purged shop is NOT_FOUND.
 */
export async function restore(shopId: string, now = new Date()): Promise<ShopView> {
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status !== 'deleted') return toView(tx, shop, sc, now)
      const status: ShopStatus = sc.activatedAt
        ? 'active'
        : sc.trialEndsAt && sc.trialEndsAt.getTime() > now.getTime()
          ? 'trial'
          : 'expired'
      const next = await touch(tx, shopId, { status, terminatedAt: null, purgeAfter: null, suspendedAt: null })
      return toView(tx, shop, next, now)
    })
    .finally(() => purgeStorefront(shopId))
}

/** Revokes every live API token of the shop and ends the staff sessions whose active shop it is */
export async function revokeAccess(conn: Conn, shopId: string, now = new Date()) {
  const tokens = await conn
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(and(eq(apiTokens.shopId, shopId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id })
  const sessions = await conn
    .delete(session)
    .where(eq(session.activeOrganizationId, shopId))
    .returning({ id: session.id })
  return { tokens: tokens.length, sessions: sessions.length }
}

export async function changePlan(shopId: string, planInput: string, now = new Date()): Promise<ShopView> {
  if (!PAID_PLANS.includes(planInput as never))
    throw new FieldError('VALIDATION_FAILED', 'Unknown plan', { plan: 'invalid' })
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status !== 'active') throw new FieldError('CONFLICT', 'Only an active shop can change plan')
      return toView(tx, shop, await touch(tx, shopId, { plan: planInput }), now)
    })
    .finally(() => purgeStorefront(shopId))
}

/** Gives a preview more time (1 to 720 hours from the later of now and its current end); an expired one comes back */
export async function extendPreview(shopId: string, hours: number, now = new Date()): Promise<ShopView> {
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    throw new FieldError('VALIDATION_FAILED', 'hours must be 1 to 720', { hours: 'invalid' })
  }
  return db
    .transaction(async (tx) => {
      const { shop, sc } = await load(tx, shopId)
      if (sc.status !== 'trial' && sc.status !== 'expired')
        throw new FieldError('CONFLICT', 'Only a preview can be extended')
      const base = Math.max(now.getTime(), sc.trialEndsAt?.getTime() ?? 0)
      const next = await touch(tx, shopId, { status: 'trial', trialEndsAt: new Date(base + hours * HOUR) })
      return toView(tx, shop, next, now)
    })
    .finally(() => purgeStorefront(shopId))
}

/** Deletes a preview for good (rows go with the shop). Active, suspended and already-deleted shops are refused. */
export async function deletePreview(shopId: string, now = new Date()) {
  return db
    .transaction(async (tx) => {
      const { sc } = await load(tx, shopId)
      if (effectiveStatus(sc, now) !== 'trial' && effectiveStatus(sc, now) !== 'expired') {
        throw new FieldError('CONFLICT', 'Only a preview can be deleted; terminate a live shop instead')
      }
      return purgeShop(tx, shopId)
    })
    .then(async (purged) => {
      await deleteStorage(purged)
      return { ok: true as const }
    })
    .finally(() => purgeStorefront(shopId))
}

type Purged = { shopId: string; objects: StoredObject[] }

/** Deletes a shop with everything that cascades from it, and returns its stored files for deleteStorage (M7) */
async function purgeShop(conn: Conn, shopId: string): Promise<Purged> {
  const objects = await fileService.storedObjects(shopId, conn)
  await conn.delete(shops).where(eq(shops.id, shopId))
  return { shopId, objects }
}

/** After the database delete is committed: the uploaded files of purged shops (M7; they used to stay on disk forever) */
export async function deleteStorage(purged: Purged | Purged[]) {
  let failed = 0
  for (const p of Array.isArray(purged) ? purged : [purged]) {
    failed += (await fileService.deleteStoredObjects(p.shopId, p.objects)).failed
  }
  return failed
}

/** Writes `expired` on trials that ran out. Returns how many. Active shops and live trials are untouched. */
export async function sweepExpired(conn: Conn = db, now = new Date()) {
  const rows = await conn
    .update(softochainShops)
    .set({ status: 'expired', updatedAt: now })
    .where(and(eq(softochainShops.status, 'trial'), lt(softochainShops.trialEndsAt, now)))
    .returning({ shopId: softochainShops.shopId })
  for (const { shopId } of rows) purgeStorefront(shopId)
  return rows.length
}

/** Removes the data of shops terminated more than PURGE_AFTER_DAYS ago (their rows go with the shop). Returns how many. */
export async function purgeTerminated(conn: Conn = db, now = new Date()) {
  const due = await conn
    .select({ shopId: softochainShops.shopId })
    .from(softochainShops)
    .where(and(eq(softochainShops.status, 'deleted'), lt(softochainShops.purgeAfter, now)))
  const purged: Purged[] = []
  for (const { shopId } of due) {
    purged.push(await purgeShop(conn, shopId))
    purgeStorefront(shopId)
  }
  return purged
}

/**
 * M7: removes unpaid previews whose trial ended more than previewPurgeDays() ago (they used to stay forever). Only
 * `expired` shops: a paid, suspended or deleted shop never matches. Returns the purged shops for deleteStorage.
 */
export async function purgeExpiredPreviews(conn: Conn = db, now = new Date()) {
  const cutoff = new Date(now.getTime() - previewPurgeDays() * DAY)
  const due = await conn
    .select({ shopId: softochainShops.shopId })
    .from(softochainShops)
    .where(and(eq(softochainShops.status, 'expired'), lt(softochainShops.trialEndsAt, cutoff)))
  const purged: Purged[] = []
  for (const { shopId } of due) {
    purged.push(await purgeShop(conn, shopId))
    purgeStorefront(shopId)
  }
  return purged
}

/** M7: drops per-shop AI usage days older than USAGE_KEEP_DAYS. Returns how many rows. */
export async function pruneUsage(conn: Conn = db, now = new Date()) {
  const rows = await conn
    .delete(softochainUsage)
    .where(lt(softochainUsage.day, today(new Date(now.getTime() - USAGE_KEEP_DAYS * DAY))))
    .returning({ day: softochainUsage.day })
  return rows.length
}

const today = (now: Date) => now.toISOString().slice(0, 10)

/**
 * Counts one AI build or edit for today; throws LIMIT_REACHED at the plan's daily cap. generations.run calls this
 * (through the ai.meter hook) before every AI run. One conditional statement, so two runs at once can't both take
 * the last one: the row is inserted at 1, or raised by 1 only while it is below the cap.
 */
export async function recordAi(shopId: string, kind: 'build' | 'edit', now = new Date(), conn: Conn = db) {
  return reserveAi(shopId, kind, today(now), conn)
}

export async function reserveAi(shopId: string, kind: 'build' | 'edit', day: string, conn: Conn = db) {
  const { sc } = await load(conn, shopId)
  const limits = limitsOf(sc)
  const cap = kind === 'build' ? limits.aiBuildsPerDay : limits.aiEditsPerDay
  const column = kind === 'build' ? softochainUsage.aiBuilds : softochainUsage.aiEdits
  const refuse = () => {
    throw new FieldError(
      'LIMIT_REACHED',
      `The daily limit of ${String(cap)} AI ${kind === 'build' ? 'builds' : 'edits'} is used up. It resets tomorrow, or upgrade the plan.`,
    )
  }
  if (cap !== null && cap < 1) refuse()
  const rows = await conn
    .insert(softochainUsage)
    .values({ shopId, day, aiBuilds: kind === 'build' ? 1 : 0, aiEdits: kind === 'edit' ? 1 : 0 })
    .onConflictDoUpdate({
      target: [softochainUsage.shopId, softochainUsage.day],
      set: kind === 'build' ? { aiBuilds: sql`${column} + 1` } : { aiEdits: sql`${column} + 1` },
      ...(cap !== null && { setWhere: lt(column, cap) }),
    })
    .returning({ used: column })
  if (!rows.length) refuse()
  return rows[0]!.used
}

/** Gives back a reservation whose AI run failed (never below 0) */
export async function releaseAi(shopId: string, kind: 'build' | 'edit', day: string, conn: Conn = db) {
  const column = kind === 'build' ? softochainUsage.aiBuilds : softochainUsage.aiEdits
  await conn
    .update(softochainUsage)
    .set(
      kind === 'build' ? { aiBuilds: sql`greatest(${column} - 1, 0)` } : { aiEdits: sql`greatest(${column} - 1, 0)` },
    )
    .where(and(eq(softochainUsage.shopId, shopId), eq(softochainUsage.day, day)))
}

/** Adds the tokens of an AI run to the shop's day */
export async function recordAiTokens(
  shopId: string,
  day: string,
  tokens: { inputTokens?: number; outputTokens?: number },
  conn: Conn = db,
) {
  const input = Math.max(0, Math.floor(tokens.inputTokens ?? 0))
  const output = Math.max(0, Math.floor(tokens.outputTokens ?? 0))
  if (!input && !output) return
  await conn
    .insert(softochainUsage)
    .values({ shopId, day, aiInputTokens: input, aiOutputTokens: output })
    .onConflictDoUpdate({
      target: [softochainUsage.shopId, softochainUsage.day],
      set: {
        aiInputTokens: sql`${softochainUsage.aiInputTokens} + ${input}`,
        aiOutputTokens: sql`${softochainUsage.aiOutputTokens} + ${output}`,
      },
    })
}

export async function usage(shopId: string, days: number, now = new Date(), conn: Conn = db) {
  const { sc } = await load(conn, shopId)
  const limits = limitsOf(sc)
  const since = today(new Date(now.getTime() - (Math.max(1, days) - 1) * DAY))
  const history = await conn
    .select()
    .from(softochainUsage)
    .where(and(eq(softochainUsage.shopId, shopId), gte(softochainUsage.day, since)))
    .orderBy(desc(softochainUsage.day))
  const todayRow = history.find((h) => h.day === today(now))
  return {
    ai_builds_today: todayRow?.aiBuilds ?? 0,
    ai_builds_limit: limits.aiBuildsPerDay,
    ai_edits_today: todayRow?.aiEdits ?? 0,
    ai_edits_limit: limits.aiEditsPerDay,
    storage_limit_mb: limits.storageMb,
    landing_pages_limit: limits.landingPages,
    // The outlets the POS app may run (null: unlimited); 0 whenever the plan has no POS
    pos_outlets: posOf(limits).posOutlets,
    // Visitor and order counts come from storefront analytics, which this install does not have yet: reported as null, not made up
    visitors_7d: null as number | null,
    orders_7d: null as number | null,
    ai_input_tokens_today: todayRow?.aiInputTokens ?? 0,
    ai_output_tokens_today: todayRow?.aiOutputTokens ?? 0,
    history: history.map((h) => ({
      day: h.day,
      ai_builds: h.aiBuilds,
      ai_edits: h.aiEdits,
      ai_input_tokens: h.aiInputTokens,
      ai_output_tokens: h.aiOutputTokens,
    })),
  }
}
