// Who is on a shop right now. Kept in memory per shop (visitor id -> latest hit), fed by every page view, event and
// heartbeat ping; on the first look at a shop after a restart it is rebuilt from the hits of the last few minutes.
// One API process holds it (the admin-ui server); several processes would each see only their own visitors.
import { and, desc, eq, gte } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { visitorHits } from './visitors.schema'

/** A visitor counts as live while a hit or heartbeat arrived within this window (the tracker pings every 30 s while visible) */
export const LIVE_WINDOW_MS = 5 * 60 * 1000

export interface Presence {
  visitorId: string
  sessionId: string
  ip: string | null
  country: string | null
  region: string | null
  city: string | null
  lat: number | null
  lon: number | null
  device: string | null
  os: string | null
  browser: string | null
  path: string
  title: string | null
  source: string
  refHost: string | null
  campaign: string | null
  /** When this session started (ms): time on site = lastSeen - sessionStart */
  sessionStart: number
  lastSeen: number
  pageviews: number
}

type Listener = () => void
const shops = new Map<string, Map<string, Presence>>()
const loaded = new Set<string>()
const listeners = new Map<string, Set<Listener>>()

function shopMap(shopId: string) {
  let m = shops.get(shopId)
  if (!m) shops.set(shopId, (m = new Map()))
  return m
}

function notify(shopId: string) {
  const set = listeners.get(shopId)
  if (set) for (const fn of set) fn()
}

export type PresenceInput = Omit<Presence, 'sessionStart' | 'lastSeen' | 'pageviews'>

/** A page view or event: the visitor is here, on `path` */
export function touch(shopId: string, p: PresenceInput, now = Date.now(), pageview = true) {
  const m = shopMap(shopId)
  const prev = m.get(p.visitorId)
  const sameSession = prev && prev.sessionId === p.sessionId
  m.set(p.visitorId, {
    ...p,
    // a later page keeps where the visit came from
    source: sameSession ? prev.source : p.source,
    refHost: sameSession ? prev.refHost : p.refHost,
    campaign: sameSession ? prev.campaign : p.campaign,
    sessionStart: sameSession ? prev.sessionStart : now,
    lastSeen: now,
    pageviews: (sameSession ? prev.pageviews : 0) + (pageview ? 1 : 0),
  })
  notify(shopId)
}

/** The visitor's live entry, if any (to carry the session's source over internal navigation) */
export const current = (shopId: string, visitorId: string): Presence | undefined => shops.get(shopId)?.get(visitorId)

/** A heartbeat: still here. Unknown visitors (the server restarted) are ignored until their next page view. */
export function ping(shopId: string, visitorId: string, sessionId: string, now = Date.now()) {
  const v = shops.get(shopId)?.get(visitorId)
  if (!v || v.sessionId !== sessionId) return false
  v.lastSeen = now
  return true
}

function prune(shopId: string, now: number) {
  const m = shops.get(shopId)
  if (!m) return
  for (const [id, v] of m) if (now - v.lastSeen > LIVE_WINDOW_MS) m.delete(id)
}

async function ensureLoaded(shopId: string, now: number) {
  if (loaded.has(shopId)) return
  loaded.add(shopId)
  const since = new Date(now - LIVE_WINDOW_MS)
  const rows = await db
    .select()
    .from(visitorHits)
    .where(and(eq(visitorHits.shopId, shopId), gte(visitorHits.ts, since)))
    .orderBy(desc(visitorHits.ts))
    .limit(5000)
  const m = shopMap(shopId)
  // newest first: the first row per visitor is their current page; older rows of the same session move the start back
  for (const r of rows) {
    const t = r.ts.getTime()
    const cur = m.get(r.visitorId)
    if (!cur) {
      m.set(r.visitorId, {
        visitorId: r.visitorId,
        sessionId: r.sessionId,
        ip: r.ip,
        country: r.country,
        region: r.region,
        city: r.city,
        lat: r.lat,
        lon: r.lon,
        device: r.device,
        os: r.os,
        browser: r.browser,
        path: r.path,
        title: r.title,
        source: r.source,
        refHost: r.refHost,
        campaign: r.campaign,
        sessionStart: t,
        lastSeen: t,
        pageviews: r.kind === 'pv' ? 1 : 0,
      })
    } else if (cur.sessionId === r.sessionId) {
      cur.sessionStart = Math.min(cur.sessionStart, t)
      cur.source = r.source
      cur.refHost = r.refHost
      cur.campaign = r.campaign
      if (r.kind === 'pv') cur.pageviews++
    }
  }
}

export interface LiveSnapshot {
  at: number
  count: number
  visitors: Presence[]
  countries: { country: string; count: number }[]
  pages: { path: string; count: number }[]
  sources: { source: string; count: number }[]
  devices: { device: string; count: number }[]
}

const countBy = <K extends string>(list: Presence[], key: (p: Presence) => string | null, name: K) => {
  const m = new Map<string, number>()
  for (const p of list) {
    const k = key(p) ?? 'Unknown'
    m.set(k, (m.get(k) ?? 0) + 1)
  }
  return [...m]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([k, count]) => ({ [name]: k, count }) as { [P in K]: string } & { count: number })
}

/** The live visitors of a shop, most recent first (at most `limit` listed; `count` is all of them) */
export async function snapshot(shopId: string, limit = 200, now = Date.now()): Promise<LiveSnapshot> {
  await ensureLoaded(shopId, now)
  prune(shopId, now)
  const all = [...(shops.get(shopId)?.values() ?? [])].sort((a, b) => b.lastSeen - a.lastSeen)
  return {
    at: now,
    count: all.length,
    visitors: all.slice(0, limit).map((v) => ({ ...v })),
    countries: countBy(all, (p) => p.country, 'country'),
    pages: countBy(all, (p) => p.path, 'path'),
    sources: countBy(all, (p) => p.source, 'source'),
    devices: countBy(all, (p) => p.device, 'device'),
  }
}

/**
 * Live snapshots of one shop: one at once, then one after every change (at most one per `minGapMs`) and at least one
 * every `idleMs` (so visitors who left drop off). Ends when `signal` aborts.
 */
export async function* stream(shopId: string, signal?: AbortSignal, minGapMs = 1000, idleMs = 15_000) {
  let dirty = true
  let wake: (() => void) | null = null
  const listener = () => {
    dirty = true
    wake?.()
  }
  let set = listeners.get(shopId)
  if (!set) listeners.set(shopId, (set = new Set()))
  set.add(listener)
  const onAbort = () => wake?.()
  signal?.addEventListener('abort', onAbort)
  try {
    let last = 0
    while (!signal?.aborted) {
      const gap = last + minGapMs - Date.now()
      if (gap > 0) await sleep(gap, signal)
      if (signal?.aborted) break
      dirty = false
      last = Date.now()
      yield await snapshot(shopId)
      if (!dirty) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, idleMs)
          wake = () => {
            clearTimeout(t)
            resolve()
          }
        })
        wake = null
      }
    }
  } finally {
    set.delete(listener)
    if (!set.size) listeners.delete(shopId)
    signal?.removeEventListener('abort', onAbort)
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    })
  })

/** Tests */
export function resetLive() {
  shops.clear()
  loaded.clear()
}
