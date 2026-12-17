// Single sign-on from FOSSBilling (A4). Contract: docs/softochain/contracts/provisioning-api.md §5.
//   token   = base64url(payload_json) + "." + base64url(HMAC_SHA256(secret, base64url(payload_json)))
//   payload = { shop_id, email, name, role, iat, exp, jti }      exp - iat = 60
import { createHmac } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import { auth } from '@shopnex/auth'
import { db, type Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import { shopMembers } from '@shopnex/tenancy/schema'
import { SSO_LIFETIME_SECONDS } from './config'
import { ensureUser, makeOwner } from './owner'
import { base64url, fromBase64url, safeEqualHex } from './signing'
import { softochainShops, softochainSsoTokens } from './softochain.schema'

export type SsoPayload = { shop_id: string; email: string; name?: string; role?: string; iat: number; exp: number; jti: string }

/** Makes a token (FOSSBilling does this in PHP; here for tests and local tools) */
export function makeSsoToken(secret: string, payload: SsoPayload) {
  const body = base64url(JSON.stringify(payload))
  const mac = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${mac}`
}

export class SsoError extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

/** Checks signature, shape, lifetime and expiry. Throws SsoError (a reason for the log, never shown to the visitor). */
export function verifySsoToken(secret: string, token: string, now = new Date()): SsoPayload {
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new SsoError('malformed')
  const expected = createHmac('sha256', secret).update(parts[0]).digest('base64url')
  if (!safeEqualHex(expected, parts[1])) throw new SsoError('bad_signature')
  let payload: SsoPayload
  try {
    payload = JSON.parse(fromBase64url(parts[0]).toString('utf8')) as SsoPayload
  } catch {
    throw new SsoError('malformed')
  }
  const ok =
    payload &&
    typeof payload.shop_id === 'string' &&
    typeof payload.email === 'string' &&
    typeof payload.jti === 'string' &&
    payload.jti.length >= 16 &&
    Number.isInteger(payload.iat) &&
    Number.isInteger(payload.exp)
  if (!ok) throw new SsoError('malformed')
  if (payload.exp - payload.iat !== SSO_LIFETIME_SECONDS) throw new SsoError('bad_lifetime')
  const t = Math.floor(now.getTime() / 1000)
  if (t >= payload.exp) throw new SsoError('expired')
  if (t < payload.iat - 30) throw new SsoError('not_yet_valid')
  return payload
}

/** Only places inside the shop's own admin or builder; anything else becomes /admin (no open redirect) */
export function safeNext(next: string | null | undefined, slug: string) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\') || /[\r\n]/.test(next)) return '/admin'
  const path = next.split(/[?#]/)[0]!
  const builder = `/builder/${slug}`
  if (path === '/admin' || path.startsWith('/admin/') || path === builder || path.startsWith(`${builder}/`)) return next
  return '/admin'
}

const SESSION_SECONDS = 60 * 60 * 24 * 7

/** A Better Auth session for the user, with the shop active, as a Set-Cookie header value */
export async function sessionCookie(userId: string, shopId: string) {
  const ctx = await auth.$context
  const session = await ctx.internalAdapter.createSession(userId, false, { activeOrganizationId: shopId })
  const { name, attributes } = ctx.authCookies.sessionToken
  // Better Auth's signed cookie: value "." base64(HMAC_SHA256(secret, value)), URL-encoded
  const signature = createHmac('sha256', ctx.secret).update(session.token).digest('base64')
  const value = encodeURIComponent(`${session.token}.${signature}`)
  const parts = [`${name}=${value}`, `Path=${attributes.path ?? '/'}`, `Max-Age=${attributes.maxAge ?? SESSION_SECONDS}`, 'HttpOnly']
  parts.push(`SameSite=${String(attributes.sameSite ?? 'lax').replace(/^./, (c) => c.toUpperCase())}`)
  if (attributes.secure) parts.push('Secure')
  return parts.join('; ')
}

/** Spends the token's jti. False when it was used before. */
export async function spendJti(conn: Conn, jti: string, exp: number, now = new Date()) {
  await conn.delete(softochainSsoTokens).where(lt(softochainSsoTokens.expiresAt, now))
  const rows = await conn
    .insert(softochainSsoTokens)
    .values({ jti, expiresAt: new Date(exp * 1000) })
    .onConflictDoNothing()
    .returning({ jti: softochainSsoTokens.jti })
  return rows.length === 1
}

/** Verifies the token and signs the person in. Returns where to send them and the cookie. */
export async function ssoLogin(secret: string, token: string, next: string | null, now = new Date()) {
  const payload = verifySsoToken(secret, token, now)
  const [row] = await db
    .select({ slug: shops.slug, status: softochainShops.status })
    .from(softochainShops)
    .innerJoin(shops, eq(shops.id, softochainShops.shopId))
    .where(eq(softochainShops.shopId, payload.shop_id))
  if (!row || row.status === 'deleted') throw new SsoError('unknown_shop')
  // Spend the token only now that it is valid and points at a real shop: a forged or stale one never burns a jti
  if (!(await spendJti(db, payload.jti, payload.exp, now))) throw new SsoError('replayed')
  const user = await ensureUser({ email: payload.email, name: payload.name ?? payload.email })
  // A billing client must never become a platform super admin just by registering with that email
  if ((user as { role?: string | null }).role === 'admin') throw new SsoError('forbidden_user')
  const [member] = await db
    .select({ id: shopMembers.id })
    .from(shopMembers)
    .where(and(eq(shopMembers.organizationId, payload.shop_id), eq(shopMembers.userId, user.id)))
  if (!member) await makeOwner(db, payload.shop_id, user.id)
  return { location: safeNext(next, row.slug), cookie: await sessionCookie(user.id, payload.shop_id), userId: user.id }
}
