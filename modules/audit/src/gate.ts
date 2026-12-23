// The route gate that enforces staff permissions on every admin route (registered as 'audit.permissions'). Only plain
// members (role member) with a list of areas are ever refused: owners, admins, super admins, unrestricted members and
// API/app tokens (which their scopes govern) always pass. The list normally comes with the request (the resolver reads
// the membership anyway); when it does not, it is read here and kept for a few seconds per shop and person, dropped as
// soon as their access changes (tenancy's staff.access-changed hook).
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import type { RouteGateInfo } from '@shopnex/rpc'
import { shopMembers } from '@shopnex/tenancy/schema'
import { PERMISSION_LABELS, areaOfRoute, canCallRoute } from './permissions'

/** How long a looked-up list is reused */
export const PERMISSIONS_CACHE_MS = 10_000

const cache = new Map<string, { permissions: readonly string[] | null; at: number }>()
const keyOf = (shopId: string, userId: string) => `${shopId}\u0000${userId}`

/** Forgets what was cached for a member (their permissions, role or membership changed) */
export function forgetMemberPermissions(shopId: string, userId: string) {
  cache.delete(keyOf(shopId, userId))
}

/** Forgets everything (tests) */
export function clearPermissionsCache() {
  cache.clear()
}

/** A member's areas in a shop (null = all, or not a member), cached for PERMISSIONS_CACHE_MS */
export async function memberPermissions(conn: Conn, shopId: string, userId: string, now = Date.now()) {
  const key = keyOf(shopId, userId)
  const hit = cache.get(key)
  if (hit && now - hit.at < PERMISSIONS_CACHE_MS) return hit.permissions
  const [row] = await conn
    .select({ role: shopMembers.role, permissions: shopMembers.permissions })
    .from(shopMembers)
    .where(and(eq(shopMembers.organizationId, shopId), eq(shopMembers.userId, userId)))
  const permissions = row && row.role === 'member' ? (row.permissions ?? null) : null
  cache.set(key, { permissions, at: now })
  return permissions
}

/** Refuses (403, `data.code` missing_permission) an admin route a restricted member's areas do not include */
export async function gatePermissions(conn: Conn, info: RouteGateInfo) {
  if (info.path[0] !== 'admin') return
  // Tokens: their scopes decide. Super admins, owners and admins: every area.
  if (!info.userId || info.viaToken || info.superAdmin || info.role !== 'member') return
  const permissions =
    info.permissions !== undefined ? info.permissions : await memberPermissions(conn, info.shopId, info.userId)
  if (canCallRoute(permissions, info.path, info.method)) return
  const area = areaOfRoute(info.path)
  throw new ORPCError('FORBIDDEN', {
    message: `You don't have access to ${PERMISSION_LABELS[area]}. Ask a shop owner or admin for it.`,
    data: { code: 'missing_permission', area },
  })
}
