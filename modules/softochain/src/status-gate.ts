// H4: a shop that is not in good standing cannot keep using the admin, the token API or AI. The storefront has its own gate
// (gate.ts, `refusalFor`); this one guards every shop route of the admin and of the Admin API (`admin.*`), whether the
// caller is staff or an API/app token.
//
// - suspended, or a preview that ended (expired): read-only. GET routes still answer, so the owner can look at and export
//   their data and reach billing; anything that writes, and every AI route, answers 403 with the reason.
// - deleted: every route answers 403. The data is only kept for the purge window, for support to restore.
// - a super admin (platform support) always passes; the platform's own routes need one anyway (superAdminOnly).
// A shop SoftoChain does not manage (no row: single mode, the default shop) is never gated.
import { ORPCError } from '@orpc/server'
import type { Conn } from '@shopnex/db'
import { addRouteGate, type RouteGateInfo } from '@shopnex/rpc'
import { billingUrl, PURGE_AFTER_DAYS } from './config'
import { refusalFor } from './gate'

/** Admin groups that spend AI credit: refused for a shop that is not in good standing, reads included */
export const AI_ADMIN_GROUPS: readonly string[] = ['ai', 'aiApp']

/** Admin groups that stay fully usable while read-only: billing/renewal and data export (writes included) */
export const STATUS_EXEMPT_ADMIN_GROUPS: readonly string[] = ['billing', 'export']

const READ_METHODS = new Set(['GET', 'HEAD'])

export type StatusDecision = { allow: true } | { allow: false; code: 'shop_suspended' | 'shop_expired' | 'shop_deleted' }

/** What a route may do for a shop in this state. Pure: the status is looked up by the caller. */
export function decide(
  refusal: 'shop_suspended' | 'shop_expired' | 'shop_deleted' | null,
  info: Omit<RouteGateInfo, 'shopId'>,
): StatusDecision {
  const [surface, group] = info.path
  if (surface !== 'admin') return { allow: true }
  if (!refusal) return { allow: true }
  if (info.superAdmin) return { allow: true }
  if (refusal === 'shop_deleted') return { allow: false, code: refusal }
  if (group && STATUS_EXEMPT_ADMIN_GROUPS.includes(group)) return { allow: true }
  if (group && AI_ADMIN_GROUPS.includes(group)) return { allow: false, code: refusal }
  // Unknown method counts as a write (oRPC's default is POST)
  if (READ_METHODS.has((info.method ?? 'POST').toUpperCase())) return { allow: true }
  return { allow: false, code: refusal }
}

export function statusMessage(code: 'shop_suspended' | 'shop_expired' | 'shop_deleted') {
  const billing = billingUrl()
  if (code === 'shop_deleted') {
    return `This site has been deleted. Its data is kept for ${PURGE_AFTER_DAYS} days: contact SoftoChain support to restore it.`
  }
  if (code === 'shop_suspended') {
    return `This site is suspended, so it is read-only: you can view and export your data, but not change it or use AI. Pay or renew at ${billing} to edit again.`
  }
  return `This site's preview has ended, so it is read-only: you can view and export your data, but not change it or use AI. Choose a plan at ${billing} to keep editing.`
}

/** Refuses an admin route the shop's status does not allow: 403 with `data.code` and whether reads still work */
export async function gateStatus(conn: Conn, info: RouteGateInfo) {
  if (info.path[0] !== 'admin' || info.superAdmin) return
  const decision = decide(await refusalFor(conn, info.shopId), info)
  if (decision.allow) return
  throw new ORPCError('FORBIDDEN', {
    message: statusMessage(decision.code),
    data: { code: decision.code, readOnly: decision.code !== 'shop_deleted', billingUrl: billingUrl() },
  })
}

export function registerStatusGate(conn: Conn) {
  addRouteGate('softochain.status', (info) => gateStatus(conn, info))
}
