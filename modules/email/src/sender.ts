// Who a shop's email comes from when it has no SMTP server of its own: the platform sender (configured once
// for the whole install, from the environment), with the shop's name as the From name and the shop's address
// as Reply-To, the way Shopify sends from its own servers. A shop that adds its own domain and publishes the
// SPF, DKIM and DMARC records shown in Settings → Email sends from that domain instead, DKIM-signed with a key
// made for the shop. Shops with their own SMTP server keep sending through it.
import { generateKeyPairSync } from 'node:crypto'
import { promises as dnsPromises } from 'node:dns'
import { eq } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { EmailError } from './email.errors'
import { type EmailSender, emailSender } from './email.schema'

// --- the platform sender (env) ---

export type PlatformSender = { url: string; from: string; spfInclude: string; dmarcReport: string | null }

/**
 * SHOPNEX_SMTP_URL: smtp(s)://user:pass@host:port of the platform's mail provider; SHOPNEX_MAIL_FROM: the
 * address it sends from (e.g. orders@mail.softochain.com). Without both, a shop without its own SMTP sends
 * nothing (messages are only logged), as before.
 */
export function platformSender(): PlatformSender | null {
  const url = process.env.SHOPNEX_SMTP_URL?.trim()
  const from = process.env.SHOPNEX_MAIL_FROM?.trim()
  if (!url || !from) return null
  const domain = from.split('@')[1] ?? ''
  return {
    url,
    from,
    spfInclude: process.env.SHOPNEX_SPF_INCLUDE?.trim() || `_spf.${domain}`,
    dmarcReport: process.env.SHOPNEX_DMARC_RUA?.trim() || null,
  }
}

/** Emails one shop may send through the platform per hour (its own SMTP has no limit here) */
export const platformLimit = () => Number(process.env.SHOPNEX_PLATFORM_EMAILS_PER_HOUR) || 500
const HOUR_MS = 3_600_000
const windows = new Map<string, { count: number; resetAt: number }>()

/** Counts one platform send for the shop; throws SEND_LIMIT past the hourly limit. Per process. */
export function takePlatformSend(shopId: string, now = Date.now(), limit = platformLimit()) {
  let w = windows.get(shopId)
  if (!w || w.resetAt <= now) {
    for (const [k, v] of windows) if (v.resetAt <= now) windows.delete(k)
    w = { count: 0, resetAt: now + HOUR_MS }
    windows.set(shopId, w)
  }
  if (w.count >= limit) throw new EmailError('SEND_LIMIT', 'This shop sent too many emails this hour, sending later')
  w.count++
}

export const resetPlatformLimits = () => windows.clear()

// --- the shop's sender identity (Settings → Email → Sender) ---

export async function senderRow(shopId: string, conn: Conn): Promise<EmailSender | null> {
  const [row] = await conn.select().from(emailSender).where(eq(emailSender.shopId, shopId))
  return row ?? null
}

export type DnsRecord = {
  purpose: 'spf' | 'dkim' | 'dmarc'
  type: 'TXT'
  host: string
  value: string
  ok: boolean | null
  found: string | null
}

/** The records the shop publishes at its domain, with the last check's result */
export function dnsRecords(row: EmailSender | null): DnsRecord[] {
  if (!row?.domain || !row.dkimSelector || !row.dkimPublicKey) return []
  const platform = platformSender()
  const include = platform?.spfInclude ?? '_spf.example.com'
  const rua = platform?.dmarcReport ?? `dmarc@${row.domain}`
  const checked = new Map((row.dnsCheck ?? []).map((c) => [c.record, c]))
  const records: Omit<DnsRecord, 'ok' | 'found'>[] = [
    { purpose: 'spf', type: 'TXT', host: row.domain, value: `v=spf1 include:${include} ~all` },
    {
      purpose: 'dkim',
      type: 'TXT',
      host: `${row.dkimSelector}._domainkey.${row.domain}`,
      value: `v=DKIM1; k=rsa; p=${row.dkimPublicKey}`,
    },
    { purpose: 'dmarc', type: 'TXT', host: `_dmarc.${row.domain}`, value: `v=DMARC1; p=none; rua=mailto:${rua}` },
  ]
  return records.map((r) => ({ ...r, ok: checked.get(r.purpose)?.ok ?? null, found: checked.get(r.purpose)?.found ?? null }))
}

export async function getSender(shopId: string, conn: Conn) {
  const row = await senderRow(shopId, conn)
  const platform = platformSender()
  return {
    fromName: row?.fromName ?? null,
    replyTo: row?.replyTo ?? null,
    accentColor: row?.accentColor ?? null,
    domain: row?.domain ?? null,
    fromLocalPart: row?.fromLocalPart ?? 'orders',
    domainVerified: Boolean(row?.domainVerifiedAt),
    domainVerifiedAt: row?.domainVerifiedAt ?? null,
    records: dnsRecords(row),
    // What a shop without its own SMTP sends from right now (null: nothing is sent)
    platformFrom: platform?.from ?? null,
  }
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const LOCAL = /^[a-z0-9](?:[a-z0-9._+-]{0,62})$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const COLOR = /^#[0-9a-f]{6}$/i

export type SenderInput = {
  fromName?: string | null
  replyTo?: string | null
  accentColor?: string | null
  domain?: string | null
  fromLocalPart?: string
}

function dkimKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  return { publicKey: publicKey.toString('base64'), privateKey }
}

/** Saves the sender identity. A new domain gets a new DKIM key and must be verified again. */
export async function updateSender(shopId: string, input: SenderInput, conn: Conn) {
  const current = await senderRow(shopId, conn)
  const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null)
  const fromName = clean(input.fromName)
  const replyTo = clean(input.replyTo)
  const accentColor = clean(input.accentColor)
  const domain = clean(input.domain)?.toLowerCase().replace(/\.$/, '')
  if (fromName && fromName.length > 80) throw new EmailError('EMAIL_FAILED', 'The From name is too long')
  if (fromName && /[\r\n<>"]/.test(fromName)) throw new EmailError('EMAIL_FAILED', 'The From name has characters email does not allow')
  if (replyTo && !EMAIL.test(replyTo)) throw new EmailError('EMAIL_FAILED', 'Enter a valid reply-to address')
  if (accentColor && !COLOR.test(accentColor)) throw new EmailError('EMAIL_FAILED', 'Colour must look like #1a73e8')
  if (domain && !DOMAIN.test(domain)) throw new EmailError('EMAIL_FAILED', 'Enter a domain like myshop.com')
  if (input.fromLocalPart !== undefined && !LOCAL.test(input.fromLocalPart))
    throw new EmailError('EMAIL_FAILED', 'Enter the part before @, like orders')

  const domainChanged = domain !== undefined && domain !== (current?.domain ?? null)
  const keys = domainChanged && domain ? dkimKeys() : null
  const values = {
    ...(fromName !== undefined && { fromName }),
    ...(replyTo !== undefined && { replyTo }),
    ...(accentColor !== undefined && { accentColor }),
    ...(input.fromLocalPart !== undefined && { fromLocalPart: input.fromLocalPart.toLowerCase() }),
    ...(domainChanged && {
      domain,
      dkimSelector: keys ? `sx${new Date().toISOString().slice(0, 7).replace('-', '')}` : null,
      dkimPublicKey: keys?.publicKey ?? null,
      dkimPrivateKey: keys ? encryptSecret(keys.privateKey) : null,
      domainVerifiedAt: null,
      dnsCheck: null,
    }),
    updatedAt: new Date(),
  }
  await conn
    .insert(emailSender)
    .values({ shopId, ...values })
    .onConflictDoUpdate({ target: emailSender.shopId, set: values })
  return getSender(shopId, conn)
}

export type TxtResolver = (host: string) => Promise<string[][]>

const lookup = async (resolve: TxtResolver, host: string) => {
  try {
    return (await resolve(host)).map((chunks) => chunks.join(''))
  } catch {
    return []
  }
}

/**
 * Looks the records up in DNS. The domain is verified (and used as From) only when all three are published;
 * one that's missing or changed later turns it back off at the next check.
 */
export async function verifyDomain(shopId: string, conn: Conn, resolve: TxtResolver = dnsPromises.resolveTxt) {
  const row = await senderRow(shopId, conn)
  if (!row?.domain) throw new EmailError('EMAIL_FAILED', 'Add a domain first')
  const records = dnsRecords(row)
  const normalize = (s: string) => s.replace(/\s+/g, '').toLowerCase()
  const check: NonNullable<EmailSender['dnsCheck']> = []
  for (const record of records) {
    const found = await lookup(resolve, record.host)
    let match: string | undefined
    if (record.purpose === 'spf') {
      const include = record.value.match(/include:(\S+)/)![1]!
      match = found.find((t) => t.startsWith('v=spf1') && t.includes(`include:${include}`))
    } else if (record.purpose === 'dkim') {
      match = found.find((t) => normalize(t).includes(`p=${normalize(row.dkimPublicKey!)}`))
    } else {
      match = found.find((t) => normalize(t).startsWith('v=dmarc1'))
    }
    check.push({ record: record.purpose, ok: Boolean(match), found: match ?? found[0] ?? null })
  }
  const ok = check.length === 3 && check.every((c) => c.ok)
  await conn
    .update(emailSender)
    .set({ dnsCheck: check, domainVerifiedAt: ok ? (row.domainVerifiedAt ?? new Date()) : null, updatedAt: new Date() })
    .where(eq(emailSender.shopId, shopId))
  return getSender(shopId, conn)
}

/** From and DKIM for a platform send */
export function platformIdentity(row: EmailSender | null, shopName: string, platform: PlatformSender) {
  const name = row?.fromName ?? shopName
  if (row?.domain && row.domainVerifiedAt && row.dkimSelector && row.dkimPrivateKey) {
    return {
      from: { name, address: `${row.fromLocalPart}@${row.domain}` },
      dkim: { domainName: row.domain, keySelector: row.dkimSelector, privateKey: decryptSecret(row.dkimPrivateKey) },
    }
  }
  return { from: { name, address: platform.from }, dkim: undefined }
}
