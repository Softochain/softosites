import { db } from '@shopnex/db'
import { channelService, storefrontKeyService } from '@shopnex/channels'
import { ROOT_DOMAIN, isMultiTenant } from './config'
import {
  ensureDefaultShop,
  getFirstMembership,
  getFirstShop,
  getMembership,
  getShopByDomain,
  getShopById,
  getShopBySlug,
} from './shops'
import { subdomainSlug } from './subdomains'
import { type ShopRole } from './tenancy.schema'
import { type Shop } from '@shopnex/core/schema'
import { storefrontGate, type StorefrontRefusal } from './hooks'

export type { ShopRole }

// superAdmin: platform super admin acting in this shop (may not be a member; acts as owner)
// permissions: the areas a plain member may open (SoftoChain staff permissions); null = every area (owners, admins,
// super admins, and members nobody has restricted)
export type AdminTenant = { shop: Shop; role: ShopRole; superAdmin: boolean; permissions: string[] | null }

// x-forwarded-host is client-controllable unless a trusted proxy sets it; fine for public
// storefront reads, but never use it for admin authorization.
function hostOf(headers: Headers) {
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? ''
  return host.split(':')[0]!.toLowerCase()
}

export const PUBLISHABLE_KEY_HEADER = 'x-shopnex-key'

// channelId: what the storefront sees is what's published on this channel
export type StorefrontResolution =
  { ok: true; shop: Shop; channelId: string } | { ok: false; reason: 'invalid_key' | 'shop_not_found' | StorefrontRefusal }

// Storefront, in order:
//   1. x-shopnex-key header → that key's shop and channel (external storefronts; an invalid key is an error,
//      never a fallback)
//   2. single mode → default shop
//   3. multi mode  → <slug>.ROOT_DOMAIN, else the shop mapped to the request host (verified domains)
// Without a key the channel is the shop's Online Store.
// SoftoChain: a shop that is suspended, expired or deleted is refused (hook `shop.storefront-gate`, see modules/softochain)
async function gated(result: StorefrontResolution): Promise<StorefrontResolution> {
  if (!result.ok) return result
  const payload: { shopId: string; refusal?: StorefrontRefusal } = { shopId: result.shop.id }
  await storefrontGate.run(db, payload)
  return payload.refusal ? { ok: false, reason: payload.refusal } : result
}

export async function resolveStorefrontShop(headers: Headers): Promise<StorefrontResolution> {
  return gated(await resolveShop(headers))
}

async function resolveShop(headers: Headers): Promise<StorefrontResolution> {
  const key = headers.get(PUBLISHABLE_KEY_HEADER)
  if (key) {
    const found = await storefrontKeyService.shopByKey(key, db)
    return found ? { ok: true, shop: found.shop, channelId: found.channelId } : { ok: false, reason: 'invalid_key' }
  }
  if (!isMultiTenant) {
    const shop = await ensureDefaultShop()
    return { ok: true, shop, channelId: (await channelService.getDefault(shop.id, db)).id }
  }
  const host = hostOf(headers)
  const slug = ROOT_DOMAIN ? subdomainSlug(host, ROOT_DOMAIN) : null
  const shop = slug ? await getShopBySlug(slug) : await getShopByDomain(host)
  return shop
    ? { ok: true, shop, channelId: (await channelService.getDefault(shop.id, db)).id }
    : { ok: false, reason: 'shop_not_found' }
}

// Admin: single → default shop; multi → session's active shop, else the user's first shop.
// Super admins can act in any shop (falling back to the oldest shop) without membership.
// Returns null when the user isn't a member of that shop.
export async function resolveAdminShop(input: {
  userId: string
  activeShopId?: string | null
  superAdmin?: boolean
}): Promise<AdminTenant | null> {
  let shop: Shop | null
  if (!isMultiTenant) {
    shop = await ensureDefaultShop()
  } else {
    const shopId = input.activeShopId ?? (await getFirstMembership(input.userId))?.organizationId
    shop = shopId ? await getShopById(shopId) : input.superAdmin ? await getFirstShop() : null
  }
  if (!shop) return null

  if (input.superAdmin) return { shop, role: 'owner', superAdmin: true, permissions: null }

  const member = await getMembership(shop.id, input.userId)
  if (!member) return null
  const role = member.role as ShopRole
  return { shop, role, superAdmin: false, permissions: role === 'member' ? (member.permissions ?? null) : null }
}
