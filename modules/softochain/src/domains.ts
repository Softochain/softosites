// Custom domains for a shop, over the tenancy domain service (which keeps the rules: public hostnames only, 20 per shop,
// DNS TXT proof). This adds what the contract returns: the DNS records the customer must set, in zone-relative names.
import { and, eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { DomainError, challengeHost, domainService } from '@shopnex/tenancy'
import { shopDomains } from '@shopnex/tenancy/schema'
import { serverIp } from './config'
import { FieldError } from './errors'

// Registrable domains with three labels that people in Bangladesh commonly use; for these the apex has three labels
const SECOND_LEVEL = new Set(['com.bd', 'net.bd', 'org.bd', 'edu.bd', 'gov.bd', 'ac.bd', 'co.bd', 'info.bd', 'ac.uk', 'co.uk'])

export function apexOf(domain: string) {
  const labels = domain.split('.')
  const lastTwo = labels.slice(-2).join('.')
  return SECOND_LEVEL.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo
}

/** The records for `domain` as zone-relative names: "@" for the apex, "www" for www.example.com */
export function dnsRecords(domain: string, token: string) {
  const apex = apexOf(domain)
  const sub = domain === apex ? '' : domain.slice(0, -(apex.length + 1))
  const ip = serverIp()
  return [
    ...(ip ? [{ type: 'A', name: sub || '@', value: ip }] : []),
    { type: 'TXT', name: sub ? `_shopnex-challenge.${sub}` : '_shopnex-challenge', value: token },
  ]
}

function fromTenancy(error: unknown): never {
  if (error instanceof DomainError) {
    const code = error.code === 'DOMAIN_TAKEN' ? 'CONFLICT' : error.code === 'DOMAIN_NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_FAILED'
    throw new FieldError(code, error.message, code === 'VALIDATION_FAILED' ? { domain: 'invalid' } : {})
  }
  throw error
}

/** Adds a domain to the shop. Idempotent (H3): when this shop already has the domain, its current state is returned
 *  instead of a conflict, so a retried activation (the first try timed out after the server committed) succeeds. */
export async function attachDomain(shopId: string, input: string) {
  const own = async () => {
    let domain: string
    try {
      domain = domainService.normalizeDomain(input)
    } catch {
      return null
    }
    const [row] = await db.select().from(shopDomains).where(and(eq(shopDomains.shopId, shopId), eq(shopDomains.domain, domain)))
    return row ?? null
  }
  const view = (row: { domain: string; verificationToken: string; verifiedAt?: Date | null }) => ({
    domain: row.domain,
    status: (row.verifiedAt ? 'verified' : 'pending') as 'verified' | 'pending',
    records: dnsRecords(row.domain, row.verificationToken),
  })
  const existing = await own()
  if (existing) return view(existing)
  try {
    return view(await domainService.addDomain(shopId, input))
  } catch (error) {
    // A concurrent add for the same shop won the race: same answer as a repeat
    if (error instanceof DomainError && error.code === 'DOMAIN_TAKEN') {
      const raced = await own()
      if (raced) return view(raced)
    }
    return fromTenancy(error)
  }
}

async function findRow(shopId: string, input: string) {
  let domain: string
  try {
    domain = domainService.normalizeDomain(input)
  } catch (error) {
    return fromTenancy(error)
  }
  const [row] = await db.select().from(shopDomains).where(and(eq(shopDomains.shopId, shopId), eq(shopDomains.domain, domain)))
  if (!row) throw new FieldError('NOT_FOUND', 'Domain not found')
  return row
}

/** Current state of a domain; while pending it looks the DNS proof up (`verify` is injectable so tests need no network) */
export async function domainStatus(shopId: string, input: string, verify: typeof domainService.verifyDomain = domainService.verifyDomain) {
  let row = await findRow(shopId, input)
  if (!row.verifiedAt) {
    const result = await verify(shopId, row.id).catch(() => ({ verified: false, domain: row }))
    row = result.domain
  }
  return {
    domain: row.domain,
    status: row.verifiedAt ? ('verified' as const) : ('pending' as const),
    verified_at: row.verifiedAt ? row.verifiedAt.toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
    records: dnsRecords(row.domain, row.verificationToken),
    challenge_host: challengeHost(row.domain),
  }
}

export async function detachDomain(shopId: string, input: string) {
  const row = await findRow(shopId, input)
  try {
    await domainService.removeDomain(shopId, row.id)
  } catch (error) {
    return fromTenancy(error)
  }
  return { ok: true as const }
}
