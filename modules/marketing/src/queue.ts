// The server-side event outbox. Events are written in the transaction that caused them (an order) or by the browser
// beacon, one row per platform, and a worker sends them with retries: claimed with FOR UPDATE SKIP LOCKED under a
// lease (several processes can run it), retried with growing delays, failed for good on a 4xx, pruned after 30 days.
import { and, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { carts } from '@shopnex/cart/schema'
import { sha256 } from './hash'
import { GA4_SERVER_EVENTS, type TrackedEvent } from './events'
import { marketingBrowserContext, marketingEvents, type MarketingEvent, type Platform } from './marketing.schema'
import { sendEvent, type FetchLike, type SendResult } from './sender'
import { credentials, type Credentials } from './settings'

const log = createLogger('marketing')

/** Seconds before each retry: 30 s, 2 min, 10 min, 30 min, 2 h, 6 h; then the event fails */
export const RETRY_DELAYS_S = [30, 120, 600, 1800, 7200, 21600]
const LEASE_MS = 60_000
const BATCH = 25
const POLL_MS = 3_000
export const RETENTION_MS = 30 * 24 * 3600_000
export const CONTEXT_RETENTION_MS = 7 * 24 * 3600_000

/** Adds an event for each platform; the same (platform, name, event id) twice is kept once */
export async function enqueue(conn: Conn, shopId: string, platforms: Platform[], event: TrackedEvent, opts: { test?: boolean } = {}) {
  const wanted = platforms.filter((p) => p !== 'ga4' || GA4_SERVER_EVENTS.includes(event.name) || opts.test)
  if (!wanted.length) return []
  return conn
    .insert(marketingEvents)
    .values(wanted.map((platform) => ({ shopId, platform, eventName: event.name, eventId: event.eventId, payload: event as unknown as Record<string, unknown>, test: !!opts.test })))
    .onConflictDoNothing()
    .returning({ id: marketingEvents.id, platform: marketingEvents.platform })
}

/** The cart token is a bearer value: only its hash is stored */
export const cartHash = (token: string) => sha256(`cart:${token}`)

/**
 * Fills in what the browser knew (fbp, fbc, ttclid, GA client id, IP, user agent) for an order's event, from the
 * identifiers recorded for the cart it was placed from. Returns null when that visitor refused the category.
 */
export async function enrich(conn: Conn, shopId: string, input: TrackedEvent, platform: Platform, respectConsent: boolean): Promise<TrackedEvent | 'refused'> {
  if (!input.orderRef) return input
  const event = await fromLandingPage(conn, shopId, input)
  const [cart] = await conn
    .select({ token: carts.token })
    .from(carts)
    .where(and(eq(carts.shopId, shopId), eq(carts.orderId, input.orderRef)))
    .limit(1)
  if (!cart) return event
  const [ctx] = await conn
    .select()
    .from(marketingBrowserContext)
    .where(and(eq(marketingBrowserContext.shopId, shopId), eq(marketingBrowserContext.cartHash, cartHash(cart.token))))
  if (!ctx) return event
  if (respectConsent && !(platform === 'ga4' ? ctx.analytics : ctx.marketing)) return 'refused'
  const user = { ...event.user }
  const set = <K extends keyof TrackedEvent['user']>(k: K, v: string | null) => {
    if (v && !user[k]) user[k] = v
  }
  set('fbp', ctx.fbp)
  set('fbc', ctx.fbc)
  set('ttclid', ctx.ttclid)
  set('ttp', ctx.ttp)
  set('gaClientId', ctx.gaClientId)
  set('ip', ctx.ip)
  set('userAgent', ctx.userAgent)
  return { ...event, user, url: event.url ?? ctx.pageUrl ?? undefined }
}

/**
 * An order placed on a landing page (modules/landing, /lp/<slug>) fired its browser Purchase with the page's own
 * event_id, recorded in landing_orders: the server event takes that id so Meta and TikTok keep one of the two, and the
 * click ids the page captured (fbp, fbc, ttclid) when the cart has none.
 */
async function fromLandingPage(conn: Conn, shopId: string, event: TrackedEvent): Promise<TrackedEvent> {
  let row: { event_id: string | null; attribution: Record<string, unknown> | null } | undefined
  try {
    const result = await conn.execute(
      sql`select event_id, attribution from landing_orders where shop_id = ${shopId} and order_id = ${event.orderRef} limit 1`,
    )
    row = result.rows[0] as typeof row
  } catch {
    return event // no landing pages in this build
  }
  if (!row) return event
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : undefined)
  const a = row.attribution ?? {}
  const user = { ...event.user }
  for (const k of ['fbp', 'fbc', 'ttclid'] as const) {
    const v = text(a[k])
    if (v && !user[k]) user[k] = v
  }
  const eventId = text(row.event_id)
  return { ...event, ...(eventId && /^[A-Za-z0-9_.:-]{1,100}$/.test(eventId) && { eventId }), user }
}

async function claim(conn: Conn, ids?: string[]): Promise<MarketingEvent[]> {
  return conn.transaction(async (tx) => {
    const due = await tx
      .select({ id: marketingEvents.id })
      .from(marketingEvents)
      .where(and(eq(marketingEvents.status, 'pending'), lte(marketingEvents.nextAttemptAt, sql`now()`), ids ? inArray(marketingEvents.id, ids) : undefined))
      .orderBy(marketingEvents.nextAttemptAt)
      .limit(BATCH)
      .for('update', { skipLocked: true })
    if (!due.length) return []
    return tx
      .update(marketingEvents)
      .set({ nextAttemptAt: sql`now() + ${LEASE_MS} * interval '1 millisecond'` })
      .where(inArray(marketingEvents.id, due.map((d) => d.id)))
      .returning()
  })
}

export type ProcessOptions = { fetch?: FetchLike; now?: () => Date }

async function attempt(conn: Conn, row: MarketingEvent, creds: Credentials, opts: ProcessOptions): Promise<SendResult> {
  const now = opts.now?.() ?? new Date()
  const attempts = row.attempts + 1
  const event = await enrich(conn, row.shopId, row.payload as unknown as TrackedEvent, row.platform, creds.config.respectConsent)
  const result: SendResult =
    event === 'refused'
      ? { ok: false, status: null, error: 'The visitor did not consent', retry: false }
      : await sendEvent(row.platform, event, creds, { test: row.test, fetch: opts.fetch })
  const skipped = event === 'refused' || (result.status === null && !result.retry)
  const retryIn = RETRY_DELAYS_S[attempts - 1]
  const giveUp = !result.retry || retryIn === undefined
  await conn
    .update(marketingEvents)
    .set({
      attempts,
      lastAttemptAt: now,
      responseStatus: result.status,
      lastError: result.error,
      ...(result.ok
        ? { status: 'succeeded' as const }
        : skipped
          ? { status: 'skipped' as const }
          : giveUp
            ? { status: 'failed' as const }
            : { nextAttemptAt: new Date(now.getTime() + retryIn * 1000) }),
    })
    .where(eq(marketingEvents.id, row.id))
  if (!result.ok && !skipped && giveUp) log.warn({ shopId: row.shopId, platform: row.platform, event: row.eventName, status: result.status }, 'marketing event failed')
  return result
}

/** One pass over what is due (or only the given rows). Returns the results by row id */
export async function processDue(conn: Conn, opts: ProcessOptions & { ids?: string[] } = {}) {
  const rows = await claim(conn, opts.ids)
  const results = new Map<string, SendResult>()
  const byShop = new Map<string, Promise<Credentials>>()
  for (const row of rows) {
    if (!byShop.has(row.shopId)) byShop.set(row.shopId, credentials(conn, row.shopId))
  }
  await Promise.all(
    rows.map(async (row) => {
      results.set(row.id, await attempt(conn, row, await byShop.get(row.shopId)!, opts))
    }),
  )
  return results
}

async function prune(conn: Conn) {
  await conn.delete(marketingEvents).where(and(ne(marketingEvents.status, 'pending'), lt(marketingEvents.createdAt, new Date(Date.now() - RETENTION_MS))))
  await conn.delete(marketingBrowserContext).where(lt(marketingBrowserContext.updatedAt, new Date(Date.now() - CONTEXT_RETENTION_MS)))
}

const globalForWorker = globalThis as unknown as { marketingWorker?: { stop: () => void } }

/** Starts the polling loop once per process. MARKETING_WORKER=off leaves it off (tests, a web-only replica) */
export function startMarketingWorker(conn: Conn) {
  if (globalForWorker.marketingWorker) return globalForWorker.marketingWorker.stop
  if (process.env.MARKETING_WORKER === 'off') return () => undefined
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let lastPrune = 0
  const tick = async () => {
    try {
      while (!stopped && (await processDue(conn)).size > 0) {
        // keep going while there is work
      }
      if (Date.now() - lastPrune > 3600_000) {
        lastPrune = Date.now()
        await prune(conn)
      }
    } catch (error) {
      log.error({ err: error instanceof Error ? error.message : String(error) }, 'marketing worker pass failed')
    }
    if (!stopped) schedule()
  }
  // unref: the worker never keeps a process alive on its own (the server's listener does; a test run can exit)
  const schedule = () => {
    timer = setTimeout(tick, POLL_MS)
    timer.unref?.()
  }
  schedule()
  const stop = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    globalForWorker.marketingWorker = undefined
  }
  globalForWorker.marketingWorker = { stop }
  return stop
}
