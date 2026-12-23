// The browser's events (softoTrack → /shopnex/events → here): validated, rate limited, and queued for the platforms
// that send server-side. The visitor's consent travels with the event and is respected here as well as in the browser.
// The browser's ad identifiers are kept per cart (hashed token), so the order's Purchase can carry them later.
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Conn } from '@shopnex/db'
import { readConfig, serverReady } from './config'
import { BEACON_EVENTS, EVENT_ID, hashedUser, type TrackedEvent } from './events'
import { marketingBrowserContext, marketingSettings, type Platform } from './marketing.schema'
import { cartHash, enqueue } from './queue'

export class BeaconError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code)
  }
}

const id = (max: number) => z.string().max(max).regex(/^[\w.\-:]*$/).optional()
const item = z.object({ id: z.string().min(1).max(100), name: z.string().max(200).optional(), price: z.number().nonnegative().max(1e9).optional(), quantity: z.number().int().positive().max(10_000).default(1), variant: z.string().max(200).optional() })

export const beaconSchema = z.object({
  event: z.enum(BEACON_EVENTS),
  eventId: z.string().regex(EVENT_ID),
  url: z.url({ protocol: /^https?$/ }).max(2000).optional(),
  value: z.number().nonnegative().max(1e10).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  items: z.array(item).max(50).optional(),
  consent: z.object({ analytics: z.boolean(), marketing: z.boolean() }),
  ids: z.object({ fbp: id(120), fbc: id(300), ttclid: id(300), ttp: id(120), ga: id(60) }).default({}),
  /** The cart token, so the order's Purchase can use these identifiers. Stored only as a hash */
  cart: z.string().min(8).max(200).optional(),
  /** A Lead form's contact details: hashed here, never stored as they are */
  lead: z.object({ email: z.string().max(200).optional(), phone: z.string().max(40).optional() }).optional(),
})
export type Beacon = z.infer<typeof beaconSchema>

// A small per-process limit per shop and IP: an honest visitor sends a handful of events a minute
const WINDOW_MS = 60_000
const LIMIT = 60
const buckets = new Map<string, { start: number; count: number }>()
export function allow(key: string, now = Date.now()) {
  const b = buckets.get(key)
  if (!b || now - b.start > WINDOW_MS) {
    if (buckets.size > 50_000) buckets.clear()
    buckets.set(key, { start: now, count: 1 })
    return true
  }
  b.count += 1
  return b.count <= LIMIT
}

const clean = (v: string | undefined | null, max = 300) => (v ? v.slice(0, max) : undefined)

export async function ingestBeacon(conn: Conn, shopId: string, input: unknown, client: { ip: string; userAgent: string }): Promise<number> {
  const parsed = beaconSchema.safeParse(input)
  if (!parsed.success) throw new BeaconError('invalid_event')
  if (!allow(`${shopId}|${client.ip}`)) throw new BeaconError('rate_limited', 429)
  const b = parsed.data
  const [row] = await conn.select().from(marketingSettings).where(eq(marketingSettings.shopId, shopId))
  if (!row) return 0
  const config = readConfig(row.config)
  const ip = /^[0-9a-fA-F:.]{3,45}$/.test(client.ip) ? client.ip : undefined
  const userAgent = clean(client.userAgent, 500)
  const consent = config.respectConsent ? b.consent : { analytics: true, marketing: true }

  if (b.cart && (consent.marketing || consent.analytics)) {
    const values = {
      fbp: b.ids.fbp ?? null,
      fbc: b.ids.fbc ?? null,
      ttclid: b.ids.ttclid ?? null,
      ttp: b.ids.ttp ?? null,
      gaClientId: b.ids.ga ?? null,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
      pageUrl: b.url ?? null,
      analytics: consent.analytics,
      marketing: consent.marketing,
      updatedAt: new Date(),
    }
    await conn
      .insert(marketingBrowserContext)
      .values({ shopId, cartHash: cartHash(b.cart), ...values })
      .onConflictDoUpdate({
        target: [marketingBrowserContext.shopId, marketingBrowserContext.cartHash],
        // An identifier the browser no longer sends keeps its last value
        set: {
          fbp: sql`coalesce(excluded.fbp, ${marketingBrowserContext.fbp})`,
          fbc: sql`coalesce(excluded.fbc, ${marketingBrowserContext.fbc})`,
          ttclid: sql`coalesce(excluded.ttclid, ${marketingBrowserContext.ttclid})`,
          ttp: sql`coalesce(excluded.ttp, ${marketingBrowserContext.ttp})`,
          gaClientId: sql`coalesce(excluded.ga_client_id, ${marketingBrowserContext.gaClientId})`,
          ip: values.ip,
          userAgent: values.userAgent,
          pageUrl: values.pageUrl,
          analytics: values.analytics,
          marketing: values.marketing,
          updatedAt: values.updatedAt,
        },
      })
  }

  const ready = serverReady(config, { meta: !!row.metaAccessToken, ga4: !!row.ga4ApiSecret, tiktok: !!row.tiktokAccessToken })
  const platforms: Platform[] = []
  if (ready.meta && consent.marketing) platforms.push('meta')
  if (ready.tiktok && consent.marketing) platforms.push('tiktok')
  if (!platforms.length) return 0
  const event: TrackedEvent = {
    name: b.event,
    eventId: b.eventId,
    time: Math.floor(Date.now() / 1000),
    url: b.url,
    value: b.value,
    currency: b.currency,
    items: b.items,
    user: {
      ...(b.lead ? hashedUser({ email: b.lead.email, phone: b.lead.phone }, config.phoneCountryCode) : {}),
      fbp: b.ids.fbp,
      fbc: b.ids.fbc,
      ttclid: b.ids.ttclid,
      ttp: b.ids.ttp,
      ip,
      userAgent,
    },
  }
  for (const k of Object.keys(event.user) as (keyof TrackedEvent['user'])[]) if (event.user[k] === undefined) delete event.user[k]
  const rows = await enqueue(conn, shopId, platforms, event)
  return rows.length
}
