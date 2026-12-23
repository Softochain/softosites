// The audit log (SoftoChain WS-8): one row per admin action that changed something. Written by a listener on every admin
// route that is not a read (rpc's addAdminRouteListener) and by the staff security events (2FA on or off, new recovery
// codes). Writing it must never fail what the person did: errors are logged and dropped by the caller.
import { and, count, desc, eq, gte, ilike, inArray, lte, type SQL } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { apiTokens, user } from '@shopnex/core/schema'
import type { AdminRouteEvent } from '@shopnex/rpc'
import type { StaffSecurityAction } from '@shopnex/tenancy'
import { shopMembers } from '@shopnex/tenancy/schema'
import { auditLog, type AuditEntry } from './audit.schema'
import { areaOfRoute, type StaffPermission } from './permissions'

/** Input keys never written: anything that could be a password, a secret, a token, a key, a code or card data */
export const SECRET_KEY = /pass|secret|token|key|code|otp|card|cvc|cvv|iban|signature/i
/** The most the details of one row take (JSON characters) */
export const DETAILS_MAX = 2048
const STRING_MAX = 200
const ARRAY_MAX = 20

type Scalar = string | number | boolean | null

function safeScalar(value: unknown): Scalar | undefined {
  if (value === null) return null
  if (typeof value === 'string') return value.length > STRING_MAX ? `${value.slice(0, STRING_MAX)}…` : value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  return undefined
}

/**
 * A few safe fields of what was sent: top-level scalars and short lists of scalars, never a key that looks secret, never
 * nested objects (addresses, line items, settings blobs), and at most DETAILS_MAX characters. Null when nothing is left.
 */
export function safeDetails(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const proto = Object.getPrototypeOf(input) as unknown
  if (proto !== Object.prototype && proto !== null) return null // FormData, File, Date…
  const details: Record<string, unknown> = {}
  let size = 2
  for (const [key, raw] of Object.entries(input)) {
    if (key === 'id' || SECRET_KEY.test(key)) continue
    let value: Scalar | Scalar[] | undefined
    if (Array.isArray(raw)) {
      const items = raw.slice(0, ARRAY_MAX).map(safeScalar)
      if (items.some((item) => item === undefined)) continue
      value = items as Scalar[]
    } else {
      value = safeScalar(raw)
    }
    if (value === undefined) continue
    const added = JSON.stringify(key).length + JSON.stringify(value).length + 2
    if (size + added > DETAILS_MAX) continue
    size += added
    details[key] = value
  }
  return Object.keys(details).length ? details : null
}

/** The caller's address: the proxy's header (Cloudflare, nginx), else the first of x-forwarded-for */
export function clientIpOf(headers: Headers | undefined): string | null {
  if (!headers) return null
  const ip =
    headers.get('cf-connecting-ip') ?? headers.get('x-real-ip') ?? headers.get('x-forwarded-for')?.split(',')[0]
  return ip?.trim().slice(0, 100) || null
}

const resourceIdOf = (input: unknown) => {
  const id = input && typeof input === 'object' ? (input as { id?: unknown }).id : undefined
  return typeof id === 'string' && id ? id.slice(0, 200) : typeof id === 'number' ? String(id) : null
}

async function actorOf(conn: Conn, userId: string | null) {
  if (!userId) return { id: null, name: null, email: null }
  const [found] = await conn.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId))
  // An account that is gone (deleted mid-request) is not referenced: the row is still written
  return { id: found ? userId : null, name: found?.name ?? null, email: found?.email ?? null }
}

async function tokenNameOf(conn: Conn, shopId: string, tokenId: string | null | undefined) {
  // App access tokens are not rows of api_tokens: their id is not a uuid, and they stay "App or API token"
  if (!tokenId || !/^[0-9a-f-]{36}$/i.test(tokenId)) return null
  const [found] = await conn
    .select({ name: apiTokens.name })
    .from(apiTokens)
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.shopId, shopId)))
  return found?.name ?? null
}

/** Writes the row for an admin route that changed something. Reads and non-admin routes write nothing. */
export async function recordAdminRoute(conn: Conn, event: AdminRouteEvent) {
  if (event.path[0] !== 'admin' || ['GET', 'HEAD', 'OPTIONS'].includes(event.method.toUpperCase())) return
  const actor = await actorOf(conn, event.viaToken ? null : event.userId)
  const tokenName = event.viaToken ? await tokenNameOf(conn, event.shopId, event.tokenId) : null
  const details = safeDetails(event.input)
  await conn.insert(auditLog).values({
    shopId: event.shopId,
    userId: actor.id,
    actorName: event.viaToken ? (tokenName ?? 'App or API token') : actor.name,
    actorEmail: actor.email,
    actorType: event.viaToken ? 'token' : event.superAdmin ? 'superadmin' : 'staff',
    area: areaOfRoute(event.path),
    action: event.path.slice(1).join('.'),
    method: event.method.toUpperCase(),
    resourceId: resourceIdOf(event.input),
    details: event.viaToken && event.tokenId ? { ...details, tokenId: event.tokenId } : details,
    ip: clientIpOf(event.headers),
  })
}

const SECURITY_ACTIONS: Record<StaffSecurityAction, string> = {
  'two_factor.enabled': 'account.twoFactor.enable',
  'two_factor.disabled': 'account.twoFactor.disable',
  'two_factor.recovery_codes_regenerated': 'account.twoFactor.regenerateRecoveryCodes',
}

/** A staff member's own account security changed: written to every shop they are on (it is account wide) */
export async function recordSecurityEvent(
  conn: Conn,
  event: { userId: string; action: StaffSecurityAction; headers?: Headers },
) {
  const memberships = await conn
    .select({ shopId: shopMembers.organizationId })
    .from(shopMembers)
    .where(eq(shopMembers.userId, event.userId))
  if (!memberships.length) return
  const actor = await actorOf(conn, event.userId)
  if (!actor.id) return
  const ip = clientIpOf(event.headers)
  await conn.insert(auditLog).values(
    memberships.map(({ shopId }) => ({
      shopId,
      userId: event.userId,
      actorName: actor.name,
      actorEmail: actor.email,
      actorType: 'staff',
      area: 'settings',
      action: SECURITY_ACTIONS[event.action],
      method: 'POST',
      resourceId: event.userId,
      details: null,
      ip,
    })),
  )
}

export type AuditFilters = {
  userId?: string
  area?: StaffPermission
  /** Part of the action, any case ("products", "cancel") */
  action?: string
  from?: Date
  to?: Date
  limit: number
  offset: number
}

/** A shop's audit log, newest first, with the filters the admin offers */
export async function listAuditLog(
  conn: Conn,
  shopId: string,
  filters: AuditFilters,
): Promise<{ items: AuditEntry[]; total: number }> {
  const where: SQL[] = [eq(auditLog.shopId, shopId)]
  if (filters.userId) where.push(eq(auditLog.userId, filters.userId))
  if (filters.area) where.push(eq(auditLog.area, filters.area))
  if (filters.action) where.push(ilike(auditLog.action, `%${filters.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))
  if (filters.from) where.push(gte(auditLog.createdAt, filters.from))
  if (filters.to) where.push(lte(auditLog.createdAt, filters.to))
  const condition = and(...where)
  const [items, [totals]] = await Promise.all([
    conn
      .select()
      .from(auditLog)
      .where(condition)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(filters.limit)
      .offset(filters.offset),
    conn.select({ total: count() }).from(auditLog).where(condition),
  ])
  return { items, total: totals?.total ?? 0 }
}

/** The people who appear in a shop's log (the person filter), most recent name first */
export async function auditActors(conn: Conn, shopId: string) {
  const rows = await conn
    .selectDistinctOn([auditLog.userId], { userId: auditLog.userId, name: auditLog.actorName, email: auditLog.actorEmail })
    .from(auditLog)
    .where(and(eq(auditLog.shopId, shopId), inArray(auditLog.actorType, ['staff', 'superadmin'])))
    .orderBy(auditLog.userId, desc(auditLog.createdAt))
  return rows.filter((r): r is { userId: string; name: string | null; email: string | null } => r.userId !== null)
}
