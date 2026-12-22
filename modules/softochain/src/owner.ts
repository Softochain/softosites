// The person who owns a shop comes from FOSSBilling: a client reference, an email and a name. ShopNex keeps them as an
// ordinary user and the shop's owner member, so every admin screen works unchanged.
//
// Identity is bound to the client reference, never to the email (C1): the first time a ref is seen a new user is made
// and bound to it in softochain_identities; afterwards that ref always resolves to that user. An email that already
// belongs to a ShopNex user not bound to this ref is refused, because FOSSBilling's email is not proof of owning the
// ShopNex account (a client can register with anyone's address).
import { and, eq } from 'drizzle-orm'
import { auth, withSignUpAllowed } from '@shopnex/auth'
import { db, type Conn } from '@shopnex/db'
import { shopMembers } from '@shopnex/tenancy/schema'
import { FieldError } from './errors'
import { softochainIdentities } from './softochain.schema'

export type OwnerInput = { ref: string; email: string; name: string }

const REF = /^[A-Za-z0-9_.:-]{1,100}$/

/** Thrown when the ref/email pair cannot be bound safely. A 409 for the provisioning API; SSO refuses the sign-in. */
export class IdentityConflict extends FieldError {
  constructor(readonly reason: 'email_taken' | 'ref_mismatch' | 'forbidden_user' | 'unbound') {
    super('CONFLICT', 'This email belongs to another account', { owner: reason })
  }
}

type AuthUser = { id: string; email: string; role?: string | null }

/** The user bound to this FOSSBilling client ref, or null */
export async function userForRef(ref: string, conn: Conn = db): Promise<AuthUser | null> {
  const [bound] = await conn.select({ userId: softochainIdentities.userId }).from(softochainIdentities).where(eq(softochainIdentities.ownerRef, ref))
  if (!bound) return null
  const ctx = await auth.$context
  return ((await ctx.internalAdapter.findUserById(bound.userId)) as AuthUser | null) ?? null
}

/** The user for this FOSSBilling client: the one bound to its ref, or a new one bound now. Never an existing user found by
 *  email alone, and never a platform super admin. */
export async function resolveOwner(input: OwnerInput): Promise<AuthUser> {
  const ref = String(input.ref ?? '').trim()
  if (!REF.test(ref)) throw new FieldError('VALIDATION_FAILED', 'Check the highlighted fields', { owner: 'invalid' })
  const bound = await userForRef(ref)
  if (bound) {
    if (bound.role === 'admin') throw new IdentityConflict('forbidden_user')
    return bound
  }
  const email = input.email.trim().toLowerCase()
  const ctx = await auth.$context
  const found = await ctx.internalAdapter.findUserByEmail(email)
  // Someone already has this email but it is not this client's identity: someone else's account (or bound to another ref)
  if (found?.user) throw new IdentityConflict('email_taken')
  const created = (await withSignUpAllowed(() =>
    ctx.internalAdapter.createUser({ email, name: input.name.trim() || email, emailVerified: false }, { method: 'softochain-fossbilling' }),
  )) as AuthUser
  const rows = await db.insert(softochainIdentities).values({ userId: created.id, ownerRef: ref }).onConflictDoNothing().returning()
  if (rows.length === 1) return created
  // Lost a race with a concurrent call for the same ref: use its user
  const winner = await userForRef(ref)
  if (!winner) throw new IdentityConflict('unbound')
  return winner
}

/** Makes the user the shop's owner member (leaves an existing membership alone) */
export async function makeOwner(conn: Conn, shopId: string, userId: string) {
  const [existing] = await conn
    .select({ id: shopMembers.id })
    .from(shopMembers)
    .where(and(eq(shopMembers.organizationId, shopId), eq(shopMembers.userId, userId)))
  if (existing) {
    await conn.update(shopMembers).set({ role: 'owner' }).where(eq(shopMembers.id, existing.id))
    return
  }
  await conn.insert(shopMembers).values({ id: crypto.randomUUID(), organizationId: shopId, userId, role: 'owner' })
}
