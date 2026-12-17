// The person who owns a shop comes from FOSSBilling: an email and a name. ShopNex keeps them as an ordinary user and
// the shop's owner member, so every admin screen works unchanged.
import { and, eq } from 'drizzle-orm'
import { auth, withSignUpAllowed } from '@shopnex/auth'
import { shopMembers } from '@shopnex/tenancy/schema'
import type { Conn } from '@shopnex/db'

export type OwnerInput = { ref: string; email: string; name: string }

/** The user with this email, created if missing (sign-up is closed in production; this is the trusted path, and it
 *  makes no shop of its own: the shop is the one being provisioned). */
export async function ensureUser(input: { email: string; name: string }) {
  const email = input.email.trim().toLowerCase()
  const ctx = await auth.$context
  const found = await ctx.internalAdapter.findUserByEmail(email)
  if (found?.user) return found.user
  return withSignUpAllowed(() =>
    ctx.internalAdapter.createUser({ email, name: input.name.trim() || email, emailVerified: false }, { method: 'softochain-fossbilling' }),
  )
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
