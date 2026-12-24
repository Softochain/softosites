// Admin routes of the per-shop features: the owner reads and switches them in Settings → Features, and a super admin
// can fix one for the platform. Not part of the ecommerce route groups, so they answer whatever is switched off.
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import { entitlementsOf, featuresOf, setOwnerFeature, setPlatformFeature, type FeatureView } from './features'
import { billingUrl } from './config'
import { isUnpaid, refusalFor } from './gate'
import { statusMessage } from './status-gate'
import { FEATURES, SHOP_CATEGORIES } from './softochain.schema'

// SoftoChainError (FieldError) answers with its declared status through the default domain error mapper
const { adminOrToken, shopManager, superAdminOnly } = createProcedures()

const featureState = z.object({
  enabled: z.boolean(),
  source: z.enum(['platform', 'owner', 'category']),
  locked: z.boolean(),
})
const featuresOutput = z.object({
  /** false for a shop SoftoChain does not manage: every feature is on and there is nothing to switch */
  managed: z.boolean(),
  category: z.enum(SHOP_CATEGORIES).nullable(),
  features: z.object({ ecommerce: featureState }),
  /**
   * Plan features: what the shop's plan includes (unmanaged shops: everything). The Apps page and the POS app read `pos`;
   * the POS app caps its registers at `posOutlets` (null: unlimited, 0 whenever `pos` is false).
   */
  entitlements: z.object({ pos: z.boolean(), posOutlets: z.number().int().nonnegative().nullable() }),
  /** H4: why the shop is read-only (suspended, preview ended), for the admin's banner; null while in good standing */
  standing: z
    .object({
      code: z.enum(['shop_suspended', 'shop_expired', 'shop_deleted']),
      readOnly: z.boolean(),
      message: z.string(),
      billingUrl: z.string(),
    })
    .nullable(),
  /** The site is not paid for yet (a preview, or one that ended): the customer stays in the chat builder, not the dashboard */
  unpaid: z.boolean(),
})
type Output = z.infer<typeof featuresOutput>

const UNMANAGED: Output = {
  managed: false,
  category: null,
  features: { ecommerce: { enabled: true, source: 'category', locked: true } },
  entitlements: { pos: true, posOutlets: null },
  standing: null,
  unpaid: false,
}
const output = (
  view: FeatureView | null,
  entitlements: Output['entitlements'] = { pos: true, posOutlets: null },
): Output => (view ? { managed: true, standing: null, unpaid: false, entitlements, ...view } : UNMANAGED)

async function withStanding(shopId: string, out: Output): Promise<Output> {
  const unpaid = out.managed ? await isUnpaid(db, shopId) : false
  out = { ...out, unpaid }
  const code = out.managed ? await refusalFor(db, shopId) : null
  if (!code) return out
  return {
    ...out,
    standing: { code, readOnly: code !== 'shop_deleted', message: statusMessage(code), billingUrl: billingUrl() },
  }
}

export const features = {
  get: adminOrToken
    .route({ method: 'GET', path: '/admin/features' })
    .output(featuresOutput)
    .handler(async ({ context }) =>
      withStanding(
        context.shop.id,
        output(await featuresOf(db, context.shop.id), await entitlementsOf(db, context.shop.id)),
      ),
    ),

  set: shopManager
    .route({ method: 'PUT', path: '/admin/features' })
    .input(z.object({ feature: z.enum(FEATURES), enabled: z.boolean() }))
    .output(featuresOutput)
    .handler(async ({ input, context }) => {
      if (!(await featuresOf(db, context.shop.id)))
        throw new ORPCError('BAD_REQUEST', { message: 'This shop has no switchable features' })
      return output(
        await setOwnerFeature(db, context.shop.id, input.feature, input.enabled),
        await entitlementsOf(db, context.shop.id),
      )
    }),

  /** Platform: `enabled: null` gives the decision back to the owner */
  setPlatform: superAdminOnly
    .route({ method: 'PUT', path: '/admin/features/platform' })
    .input(z.object({ feature: z.enum(FEATURES), enabled: z.boolean().nullable() }))
    .output(featuresOutput)
    .handler(async ({ input, context }) =>
      output(
        await setPlatformFeature(db, context.shop.id, input.feature, input.enabled),
        await entitlementsOf(db, context.shop.id),
      ),
    ),
}
