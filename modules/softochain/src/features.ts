// Per-shop feature flags. Today one flag: `ecommerce` (products, collections, orders, cart and checkout, customers,
// payments, shipping, discounts, gift cards, taxes, store import). Every shop category shares one admin; the flag decides
// whether the shop routes answer.
//
// Who decides, strongest first: the platform admin (featureOverrides) > the shop owner (features) > the category
// (ecommerce on only for the `ecommerce` category). Turning a feature off never deletes data: it only stops the
// routes from answering, so turning it on again brings everything back.
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { addRouteGate } from '@shopnex/rpc'
import { FieldError } from './errors'
import {
  FEATURES,
  SHOP_CATEGORIES,
  SHOP_KINDS,
  softochainShops,
  type Feature,
  type FeatureFlags,
  type ShopCategory,
  type ShopKind,
  type SoftochainShop,
} from './softochain.schema'

/** Admin routes (`admin.<group>`) that belong to ecommerce. Pages, menus, files, themes, domains, staff, AI... stay on. */
export const ECOMMERCE_ADMIN_GROUPS: readonly string[] = [
  'products',
  'collections',
  'customers',
  'orders',
  'analytics',
  'discounts',
  'giftCards',
  'storeImport',
  'shippingRates',
  'carrierServices',
  'carrierServicesApp',
  'paymentMethods',
  'paymentApps',
  'paymentsApp',
  'paymentSessions',
  'taxRates',
]

/** Storefront routes (`storefront.<group>`) that belong to ecommerce. `shop`, `pages`, `menu` and `theme` stay on. */
export const ECOMMERCE_STOREFRONT_GROUPS: readonly string[] = ['products', 'collections', 'cart', 'customer', 'checkout']

/** The feature a route belongs to, or null when the route is always available */
export function featureOfRoute(path: readonly string[]): Feature | null {
  const [surface, group] = path
  if (surface === 'admin' && group && ECOMMERCE_ADMIN_GROUPS.includes(group)) return 'ecommerce'
  if (surface === 'storefront' && group && ECOMMERCE_STOREFRONT_GROUPS.includes(group)) return 'ecommerce'
  return null
}

/** A category for a caller that sends only the old `kind`: a store is ecommerce, the other kinds are their own category */
export function categoryFromKind(kind: ShopKind): ShopCategory {
  return kind === 'store' ? 'ecommerce' : kind === 'wordpress' ? 'other' : kind
}

export function validateCategory(value: unknown, kind: ShopKind): ShopCategory {
  if (value == null) return categoryFromKind(kind)
  if (typeof value !== 'string' || !SHOP_CATEGORIES.includes(value as ShopCategory)) {
    throw new FieldError('VALIDATION_FAILED', 'Check the highlighted fields', { category: 'invalid' })
  }
  return value as ShopCategory
}

export type FeatureSource = 'platform' | 'owner' | 'category'
export type FeatureState = {
  /** What is on right now */
  enabled: boolean
  /** Who decided it */
  source: FeatureSource
  /** The owner cannot change it: the platform admin has set it */
  locked: boolean
}
export type FeatureView = { category: ShopCategory; features: Record<Feature, FeatureState> }

type FeatureRow = Pick<SoftochainShop, 'category' | 'features' | 'featureOverrides'>

const categoryDefault = (category: string, feature: Feature) => feature === 'ecommerce' && category === 'ecommerce'

export function resolveFeature(row: FeatureRow, feature: Feature): FeatureState {
  const platform = row.featureOverrides?.[feature]
  if (typeof platform === 'boolean') return { enabled: platform, source: 'platform', locked: true }
  const owner = row.features?.[feature]
  if (typeof owner === 'boolean') return { enabled: owner, source: 'owner', locked: false }
  return { enabled: categoryDefault(row.category, feature), source: 'category', locked: false }
}

export function featureView(row: FeatureRow): FeatureView {
  return {
    category: row.category as ShopCategory,
    features: Object.fromEntries(FEATURES.map((f) => [f, resolveFeature(row, f)])) as Record<Feature, FeatureState>,
  }
}

async function rowOf(conn: Conn, shopId: string) {
  const [row] = await conn.select().from(softochainShops).where(eq(softochainShops.shopId, shopId))
  return row ?? null
}

/** A shop that SoftoChain does not manage (single mode, the default shop) has every feature on and nothing to switch */
export async function isFeatureEnabled(conn: Conn, shopId: string, feature: Feature): Promise<boolean> {
  const row = await rowOf(conn, shopId)
  return row ? resolveFeature(row, feature).enabled : true
}

/** The state the admin shows: null when the shop is not managed by SoftoChain */
export async function featuresOf(conn: Conn, shopId: string): Promise<FeatureView | null> {
  const row = await rowOf(conn, shopId)
  return row ? featureView(row) : null
}

function checkFeature(feature: unknown): Feature {
  if (!FEATURES.includes(feature as Feature)) {
    throw new FieldError('VALIDATION_FAILED', 'Unknown feature', { feature: 'invalid' })
  }
  return feature as Feature
}

function checkEnabled(enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new FieldError('VALIDATION_FAILED', 'enabled must be true or false', { enabled: 'invalid' })
  return enabled
}

/** The shop owner turns a feature on or off. Refused while the platform has fixed it. Data is never touched. */
export async function setOwnerFeature(conn: Conn, shopId: string, featureInput: unknown, enabledInput: unknown): Promise<FeatureView> {
  const feature = checkFeature(featureInput)
  const enabled = checkEnabled(enabledInput)
  const row = await rowOf(conn, shopId)
  if (!row) throw new FieldError('NOT_FOUND', 'Shop not found')
  if (typeof row.featureOverrides?.[feature] === 'boolean') {
    throw new FieldError('CONFLICT', 'This feature was set by SoftoChain support. Contact support to change it.')
  }
  const [next] = await conn
    .update(softochainShops)
    .set({ features: { ...row.features, [feature]: enabled }, updatedAt: new Date() })
    .where(eq(softochainShops.shopId, shopId))
    .returning()
  return featureView(next!)
}

/** The platform admin forces a feature on or off, or (null) hands the decision back to the owner and the category */
export async function setPlatformFeature(conn: Conn, shopId: string, featureInput: unknown, enabledInput: unknown): Promise<FeatureView> {
  const feature = checkFeature(featureInput)
  if (enabledInput !== null) checkEnabled(enabledInput)
  const row = await rowOf(conn, shopId)
  if (!row) throw new FieldError('NOT_FOUND', 'Shop not found')
  const overrides: FeatureFlags = { ...row.featureOverrides }
  if (enabledInput === null) delete overrides[feature]
  else overrides[feature] = enabledInput as boolean
  const [next] = await conn
    .update(softochainShops)
    .set({ featureOverrides: overrides, updatedAt: new Date() })
    .where(eq(softochainShops.shopId, shopId))
    .returning()
  return featureView(next!)
}

/** Refuses a shop route whose feature is off. The admin gets 403 `feature_disabled`, a storefront a plain 404. */
export async function gateRoute(conn: Conn, shopId: string, path: readonly string[]) {
  const feature = featureOfRoute(path)
  if (!feature) return
  if (await isFeatureEnabled(conn, shopId, feature)) return
  if (path[0] === 'storefront') throw new ORPCError('NOT_FOUND', { message: 'Not found' })
  throw new ORPCError('FORBIDDEN', {
    message: 'Ecommerce is turned off for this site. Turn it on in Settings → Features.',
    data: { code: 'feature_disabled', feature },
  })
}

export function registerFeatureGate(conn: Conn) {
  addRouteGate('softochain.features', ({ shopId, path }) => gateRoute(conn, shopId, path))
}
