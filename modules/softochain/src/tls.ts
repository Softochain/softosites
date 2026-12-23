// On-demand TLS "ask" decision (A6): Caddy asks before it requests a certificate for a host; the answer is yes only for
// hosts that really belong to a shop that still exists, so nobody can make the server request certificates for
// arbitrary names (Let's Encrypt rate limits, abuse).
import { and, eq, isNotNull } from 'drizzle-orm'
import { shops } from '@shopnex/core/schema'
import type { Conn } from '@shopnex/db'
import { ROOT_DOMAIN, subdomainSlug } from '@shopnex/tenancy'
import { shopDomains } from '@shopnex/tenancy/schema'
import { softochainShops } from './softochain.schema'

/** "Shop.Example.COM:443." -> "shop.example.com"; null for anything that is not a plain hostname */
export function normalizeHost(input: string | null | undefined) {
  const host = (input ?? '').trim().toLowerCase().replace(/:\d{1,5}$/, '').replace(/\.$/, '')
  return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && !host.includes('..') ? host : null
}

function appHost() {
  try {
    return new URL(process.env.APP_URL ?? 'http://localhost:3000').hostname.toLowerCase()
  } catch {
    return null
  }
}

async function shopIsLive(conn: Conn, shopId: string) {
  const [row] = await conn.select({ status: softochainShops.status }).from(softochainShops).where(eq(softochainShops.shopId, shopId))
  return !row || row.status !== 'deleted'
}

export async function isHostAllowed(conn: Conn, input: string | null | undefined): Promise<boolean> {
  const host = normalizeHost(input)
  if (!host) return false
  if (host === appHost()) return true
  if (ROOT_DOMAIN) {
    if (host === ROOT_DOMAIN.host) return false
    const slug = subdomainSlug(host, ROOT_DOMAIN)
    if (slug) {
      const [shop] = await conn.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug))
      return !!shop && (await shopIsLive(conn, shop.id))
    }
    // Under the root but not a valid shop label (deeper host, reserved name): never
    if (host.endsWith(`.${ROOT_DOMAIN.host}`)) return false
  }
  const [domain] = await conn
    .select({ shopId: shopDomains.shopId })
    .from(shopDomains)
    .where(and(eq(shopDomains.domain, host), isNotNull(shopDomains.verifiedAt)))
  return !!domain && (await shopIsLive(conn, domain.shopId))
}

export type SyncDomain = { domain: string; shop_id: string; status: 'live' | 'suspended' }

/**
 * Domains the host's nginx must serve: verified, shop not deleted. `suspended` (also expired) tells the host to add a
 * noindex header; the storefront itself already answers those with the "closed" page.
 * The host-side sync script (deploy/nginx/softosites-sync-domains.sh) installs what is listed and removes the rest.
 */
export async function listSyncDomains(conn: Conn): Promise<SyncDomain[]> {
  const rows = await conn
    .select({ domain: shopDomains.domain, shopId: shopDomains.shopId, status: softochainShops.status })
    .from(shopDomains)
    .leftJoin(softochainShops, eq(softochainShops.shopId, shopDomains.shopId))
    .where(isNotNull(shopDomains.verifiedAt))
  return rows
    .filter((r) => r.status !== 'deleted' && normalizeHost(r.domain))
    .map((r) => ({ domain: r.domain, shop_id: r.shopId, status: r.status === 'suspended' || r.status === 'expired' ? ('suspended' as const) : ('live' as const) }))
    .sort((a, b) => a.domain.localeCompare(b.domain))
}

/**
 * Shop subdomains the host must hold a certificate for (deploy/nginx/softosites-sync-shop-certs.sh, HTTP-01): every shop
 * not deleted, as <slug>.<root>. Suspended shops stay listed (they show the "closed" page over https).
 */
export async function listShopHosts(conn: Conn): Promise<string[]> {
  if (!ROOT_DOMAIN) return []
  const root = ROOT_DOMAIN
  const rows = await conn
    .select({ slug: shops.slug, status: softochainShops.status })
    .from(shops)
    .leftJoin(softochainShops, eq(softochainShops.shopId, shops.id))
  return [
    ...new Set(
      rows
        .filter((r) => r.status !== 'deleted' && r.slug && subdomainSlug(`${r.slug}.${root.host}`, root) === r.slug)
        .map((r) => `${r.slug}.${root.host}`.toLowerCase()),
    ),
  ].sort()
}
