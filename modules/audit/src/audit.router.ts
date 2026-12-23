import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { user } from '@shopnex/core/schema'
import { createProcedures, pagination } from '@shopnex/rpc'
import { staffService } from '@shopnex/tenancy'
import { memberOutput } from '@shopnex/tenancy/contract'
import { shopMembers } from '@shopnex/tenancy/schema'
import { auditActors, listAuditLog } from './audit'
import { STAFF_PERMISSIONS, canUsePos, effectivePermissions } from './permissions'
import { registerAudit } from './register'

// The gate and the listener are in place as soon as the routes are mounted (modules/api imports this module)
registerAudit()

const { admin, shopManager, scoped } = createProcedures()

const permission = z.enum(STAFF_PERMISSIONS)

const auditEntryOutput = z.object({
  id: z.string(),
  userId: z.string().nullable(),
  actorName: z.string().nullable(),
  actorEmail: z.string().nullable(),
  actorType: z.string(),
  area: z.string(),
  action: z.string(),
  method: z.string(),
  resourceId: z.string().nullable(),
  details: z.record(z.string(), z.unknown()).nullable(),
  ip: z.string().nullable(),
  createdAt: z.date(),
})

const auditListInput = pagination.extend({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  userId: z.string().trim().min(1).max(200).optional(),
  area: permission.optional(),
  action: z.string().trim().min(1).max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
})

// Settings → Audit log: what was changed in the shop, by whom, from where. Owners and admins (and super admins).
export const auditLog = {
  list: shopManager
    .route({ method: 'GET', path: '/admin/audit-log' })
    .input(auditListInput)
    .output(
      z.object({
        items: z.array(auditEntryOutput),
        total: z.number().int(),
        actors: z.array(z.object({ userId: z.string(), name: z.string().nullable(), email: z.string().nullable() })),
      }),
    )
    .handler(async ({ input, context }) => {
      const [page, actors] = await Promise.all([
        listAuditLog(db, context.shop.id, input),
        auditActors(db, context.shop.id),
      ])
      return { ...page, actors }
    }),
}

const actorOf = (context: { user: { id: string }; role: 'owner' | 'admin' | 'member'; superAdmin: boolean }) => ({
  userId: context.user.id,
  role: context.role,
  superAdmin: context.superAdmin,
})

// Merged into admin.staff by modules/api: the signed-in person's own access, and the areas of a member
export const staff = {
  // Every staff member (an open route): what they can open, for the sidebar, and whether their 2FA is on
  me: admin
    .route({ method: 'GET', path: '/admin/staff/me' })
    .output(
      z.object({
        userId: z.string(),
        role: z.enum(['owner', 'admin', 'member']),
        superAdmin: z.boolean(),
        /** Every area they can open (all of them unless they are a restricted member) */
        permissions: z.array(permission),
        /** Their areas are limited by an owner or admin */
        restricted: z.boolean(),
        twoFactorEnabled: z.boolean(),
      }),
    )
    .handler(async ({ context }) => {
      const [[member], [account]] = await Promise.all([
        db
          .select({ permissions: shopMembers.permissions })
          .from(shopMembers)
          .where(and(eq(shopMembers.organizationId, context.shop.id), eq(shopMembers.userId, context.user.id))),
        db.select({ twoFactorEnabled: user.twoFactorEnabled }).from(user).where(eq(user.id, context.user.id)),
      ])
      const raw = member?.permissions ?? null
      const restricted = !context.superAdmin && context.role === 'member' && raw !== null
      return {
        userId: context.user.id,
        role: context.role,
        superAdmin: context.superAdmin,
        permissions: effectivePermissions({ role: context.role, superAdmin: context.superAdmin, permissions: raw }),
        restricted,
        twoFactorEnabled: account?.twoFactorEnabled ?? false,
      }
    }),

  // SoftoChain POS: whether a signed-in person may use the POS app (the app asks with its token for the user in its session)
  posAccess: scoped('read_orders')
    .route({ method: 'GET', path: '/admin/staff/pos-access/{userId}' })
    .input(z.object({ userId: z.string().min(1).max(200) }))
    .output(
      z.object({
        userId: z.string(),
        allowed: z.boolean(),
        role: z.enum(['owner', 'admin', 'member']).nullable(),
        // Printed on receipts as the cashier: the staff member's name (only for members of this shop)
        name: z.string().nullable(),
      }),
    )
    .handler(async ({ input, context }) => {
      const [member] = await db
        .select({ role: shopMembers.role, permissions: shopMembers.permissions, name: user.name })
        .from(shopMembers)
        .leftJoin(user, eq(user.id, shopMembers.userId))
        .where(and(eq(shopMembers.organizationId, context.shop.id), eq(shopMembers.userId, input.userId)))
      const role = (member?.role ?? null) as 'owner' | 'admin' | 'member' | null
      return {
        userId: input.userId,
        allowed: canUsePos({ role, permissions: member?.permissions ?? null }),
        role,
        name: member ? member.name || null : null,
      }
    }),

  // A plain member's areas (null: everything). Owners change anyone but owners, admins change members; not yourself.
  updatePermissions: shopManager
    .route({ method: 'PUT', path: '/admin/staff/members/{id}/permissions' })
    .input(z.object({ id: z.string(), permissions: z.array(permission).max(STAFF_PERMISSIONS.length).nullable() }))
    .output(memberOutput)
    .handler(({ input, context }) =>
      staffService.updatePermissions(context.shop.id, actorOf(context), input.id, input.permissions),
    ),
}
