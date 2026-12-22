// Single sign-on from FOSSBilling (A4). Contract: docs/softochain/contracts/provisioning-api.md §5.
//   token   = base64url(payload_json) + "." + base64url(HMAC_SHA256(key, base64url(payload_json)))
//   key     = the SSO key derived from the shared secret (keys.ts, L2); the raw secret only from older modules
//   payload = { shop_id, ref, email, name, role, iat, exp, jti }      exp - iat = 60
// The person signed in is always the shop's bound owner (C1): the user bound to the shop's owner_ref. A token whose ref
// differs from the shop's owner is refused, and a user is never picked by email alone.
import { createHmac } from 'node:crypto'
import { and, eq, isNull, lt } from 'drizzle-orm'
import { auth } from '@shopnex/auth'
import { db, type Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import { shopMembers } from '@shopnex/tenancy/schema'
import { createLogger } from '@shopnex/log'
import { SSO_LIFETIME_SECONDS } from './config'
import { deriveKey, verificationKeys, type VerificationKey } from './keys'
import { IdentityConflict, makeOwner, resolveOwner, userForRef } from './owner'
import { base64url, fromBase64url, safeEqualHex } from './signing'
import { softochainShops, softochainSsoTokens } from './softochain.schema'

export type SsoPayload = { shop_id: string; ref?: string | null; email: string; name?: string; role?: string; iat: number; exp: number; jti: string }

/** Makes a token (FOSSBilling does this in PHP; here for tests and local tools). `legacy` signs with the raw secret. */
export function makeSsoToken(secret: string, payload: SsoPayload, options: { legacy?: boolean } = {}) {
  const body = base64url(JSON.stringify(payload))
  const mac = createHmac('sha256', options.legacy ? secret : deriveKey(secret, 'sso')).update(body).digest('base64url')
  return `${body}.${mac}`
}

const log = createLogger('softochain')
const keysFor = (secret: string | readonly VerificationKey[]) => (typeof secret === 'string' ? verificationKeys('sso', { secrets: [secret] }) : secret)

export class SsoError extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

/**
 * Checks signature, shape, lifetime and expiry. Throws SsoError (a reason for the log, never shown to the visitor).
 * `secret` is one shared secret (its derived key, and the raw secret while legacy signatures are on) or the exact keys.
 */
export function verifySsoToken(secret: string | readonly VerificationKey[], token: string, now = new Date()): SsoPayload {
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new SsoError('malformed')
  let match: VerificationKey | undefined
  for (const candidate of keysFor(secret)) {
    const expected = createHmac('sha256', candidate.key).update(parts[0]).digest('base64url')
    if (safeEqualHex(expected, parts[1]) && !match) match = candidate
  }
  if (!match) throw new SsoError('bad_signature')
  if (match.legacy) log.warn('softochain sso: token signed with the raw shared secret (update the FOSSBilling module, then set SOFTOCHAIN_LEGACY_SIGNATURES=off)')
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
    (payload.ref == null || typeof payload.ref === 'string') &&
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
export async function ssoLogin(secret: string | readonly VerificationKey[], token: string, next: string | null, now = new Date()) {
  const payload = verifySsoToken(secret, token, now)
  const [row] = await db
    .select({ slug: shops.slug, status: softochainShops.status, ownerRef: softochainShops.ownerRef, ownerUserId: softochainShops.ownerUserId })
    .from(softochainShops)
    .innerJoin(shops, eq(shops.id, softochainShops.shopId))
    .where(eq(softochainShops.shopId, payload.shop_id))
  if (!row || row.status === 'deleted') throw new SsoError('unknown_shop')
  // Spend the token only now that it is valid and points at a real shop: a forged or stale one never burns a jti
  if (!(await spendJti(db, payload.jti, payload.exp, now))) throw new SsoError('replayed')
  const user = await ownerForSso(payload, row)
  // A billing client must never become a platform super admin
  if (user.role === 'admin') throw new SsoError('forbidden_user')
  const [member] = await db
    .select({ id: shopMembers.id })
    .from(shopMembers)
    .where(and(eq(shopMembers.organizationId, payload.shop_id), eq(shopMembers.userId, user.id)))
  if (!member) await makeOwner(db, payload.shop_id, user.id)
  return { location: safeNext(next, row.slug), cookie: await sessionCookie(user.id, payload.shop_id), userId: user.id }
}

/** The user to sign in: the shop's bound owner. Refuses a token for someone else. */
async function ownerForSso(payload: SsoPayload, shop: { ownerRef: string | null; ownerUserId: string | null }) {
  const ref = payload.ref?.trim() || null
  if (shop.ownerRef) {
    if (ref && ref !== shop.ownerRef) throw new SsoError('owner_mismatch')
    const user = await userForRef(shop.ownerRef)
    if (!user) throw new SsoError('unbound_owner')
    if (shop.ownerUserId && shop.ownerUserId !== user.id) throw new SsoError('owner_mismatch')
    // A token without a ref (an older billing module) must at least name the owner's email
    if (!ref && user.email.toLowerCase() !== payload.email.trim().toLowerCase()) throw new SsoError('owner_mismatch')
    return user
  }
  // A shop with no owner yet (a guest preview): only a token that names a billing client can bind it, through its ref
  if (!ref) throw new SsoError('owner_mismatch')
  try {
    const user = await resolveOwner({ ref, email: payload.email, name: payload.name ?? payload.email })
    const bound = await db
      .update(softochainShops)
      .set({ ownerRef: ref, ownerUserId: user.id, updatedAt: new Date() })
      .where(and(eq(softochainShops.shopId, payload.shop_id), isNull(softochainShops.ownerRef)))
      .returning({ shopId: softochainShops.shopId })
    // Someone else bound it a moment ago
    if (bound.length !== 1) throw new SsoError('owner_mismatch')
    return user
  } catch (e) {
    if (e instanceof IdentityConflict) throw new SsoError(e.reason === 'forbidden_user' ? 'forbidden_user' : 'owner_mismatch')
    throw e
  }
}
