// Background upkeep, once per process (off with VISITORS_JOBS=off):
// - rollup: recompute visitor_daily for the days that received hits (every 10 min; history views also refresh today)
// - retention: delete raw hits older than the shop's retention_days, 10k rows per pass (rollups stay)
// - conversions: link new orders to the visit whose cart produced them (every minute)
import { sql } from 'drizzle-orm'
import { db, withAdvisoryLock } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { getSettings } from './settings'
import { flush } from './store'

const log = createLogger('visitors')
const GLOBAL = Symbol.for('visitors.jobs')
const LOCK_ROLLUP = 0x76697301
const LOCK_RETENTION = 0x76697302
const LOCK_CONVERSIONS = 0x76697303

type Row = Record<string, unknown>
const rows = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Row[] }).rows

/** Local calendar day of `at` in `tz`, "YYYY-MM-DD" */
export function localDay(at: Date, tz: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

/** Recomputes the rollup rows of one shop for one local day (in the shop's timezone) */
export async function rollupDay(shopId: string, day: string) {
  const { timezone: tz } = await getSettings(shopId)
  const from = sql`(${day}::date::timestamp at time zone ${tz})`
  const to = sql`((${day}::date + 1)::timestamp at time zone ${tz})`
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from visitor_daily where shop_id = ${shopId} and day = ${day}::date`)
    await tx.execute(sql`
      with h as (
        select * from visitor_hits where shop_id = ${shopId} and ts >= ${from} and ts < ${to}
      ),
      -- where a session came from is its first hit's source and campaign
      s as (
        select distinct on (session_id) session_id, source, campaign from h order by session_id, ts
      ),
      hs as (
        select h.*, s.source as s_source, s.campaign as s_campaign from h join s using (session_id)
      ),
      dims as (
        select '' as dim, '' as key, * from hs
        union all select 'page', path, * from hs where kind = 'pv'
        union all select 'source', s_source, * from hs
        union all select 'campaign', s_campaign, * from hs where s_campaign is not null
        union all select 'country', coalesce(country, ''), * from hs
        union all select 'device', coalesce(device, ''), * from hs
        union all select 'browser', coalesce(browser, ''), * from hs
        union all select 'os', coalesce(os, ''), * from hs
        union all select 'event', event, * from hs where kind = 'ev' and event is not null
      )
      insert into visitor_daily (shop_id, day, dim, key, pageviews, visitors, sessions)
      select ${shopId}, ${day}::date, dim, left(key, 500),
        count(*) filter (where kind = 'pv' or dim = 'event')::int,
        count(distinct visitor_id)::int,
        count(distinct session_id)::int
      from dims group by dim, left(key, 500)
      on conflict (shop_id, day, dim, key) do update
        set pageviews = excluded.pageviews, visitors = excluded.visitors, sessions = excluded.sessions
    `)
  })
}

// shop -> days touched since the last rollup pass
const touched = new Map<string, Set<string>>()

export async function markTouched(shopId: string, at = new Date()) {
  const { timezone } = await getSettings(shopId)
  let days = touched.get(shopId)
  if (!days) touched.set(shopId, (days = new Set()))
  days.add(localDay(at, timezone))
}

/** Rolls up every touched day; with `scanRecent`, also every shop with hits in the last 2 days (after a restart) */
export async function runRollup(scanRecent = false) {
  await flush()
  if (scanRecent) {
    const recent = await rows(sql`select distinct shop_id from visitor_hits where ts > now() - interval '2 days'`)
    const now = new Date()
    for (const r of recent) {
      const shopId = String(r.shop_id)
      const { timezone } = await getSettings(shopId)
      let days = touched.get(shopId)
      if (!days) touched.set(shopId, (days = new Set()))
      days.add(localDay(new Date(now.getTime() - 86_400_000), timezone))
      days.add(localDay(now, timezone))
    }
  }
  const work = [...touched]
  touched.clear()
  let n = 0
  await withAdvisoryLock(LOCK_ROLLUP, async () => {
    for (const [shopId, days] of work)
      for (const day of days) {
        await rollupDay(shopId, day)
        n++
      }
  })
  return n
}

/** Deletes raw hits past each shop's retention (default 30 days), at most `batch` rows per call */
export async function runRetention(batch = 10_000) {
  return withAdvisoryLock(LOCK_RETENTION, async () => {
    const res = await rows(sql`
      with old as (
        select h.id from visitor_hits h
        left join visitor_settings s on s.shop_id = h.shop_id
        where h.ts < now() - make_interval(days => coalesce(s.retention_days, 30))
        limit ${batch}
      )
      delete from visitor_hits where id in (select id from old) returning 1 as x
    `)
    return res.length
  })
}

/** Links orders of the last 2 days to the visit (first-touch source of that session) that carried their cart id */
export async function runConversions() {
  await flush()
  return withAdvisoryLock(LOCK_CONVERSIONS, async () => {
    const res = await rows(sql`
      insert into visitor_conversions (order_id, shop_id, visitor_id, session_id, source, campaign, total_cents, currency, ordered_at)
      select distinct on (o.id) o.id, o.shop_id, h.visitor_id, h.session_id,
        coalesce((select f.source from visitor_hits f
                  where f.shop_id = h.shop_id and f.visitor_id = h.visitor_id and f.session_id = h.session_id
                  order by f.ts limit 1), h.source),
        (select f.campaign from visitor_hits f
         where f.shop_id = h.shop_id and f.visitor_id = h.visitor_id and f.session_id = h.session_id
         order by f.ts limit 1),
        o.total_cents, o.currency, o.created_at
      from orders o
      join carts c on c.order_id = o.id
      join visitor_hits h on h.cart_id = c.id and h.shop_id = o.shop_id
      where o.created_at > now() - interval '2 days'
        and not exists (select 1 from visitor_conversions vc where vc.order_id = o.id)
      order by o.id, h.ts desc
      on conflict (order_id) do nothing
      returning 1 as x
    `)
    return res.length
  })
}

export function startJobs() {
  const g = globalThis as Record<symbol, unknown>
  if (g[GLOBAL] || process.env.VISITORS_JOBS === 'off') return
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    const t = setInterval(() => fn().catch((err: unknown) => log.error({ err }, `visitors ${name} failed`)), ms)
    ;(t as { unref?: () => void }).unref?.()
    return t
  }
  g[GLOBAL] = [
    every(60_000, 'conversions', runConversions),
    every(10 * 60_000, 'rollup', () => runRollup()),
    every(15 * 60_000, 'retention', async () => {
      // a few passes per run so a backlog drains without one long delete
      for (let i = 0; i < 10 && (await runRetention()) > 0; i++);
    }),
  ]
  const boot = setTimeout(() => runRollup(true).catch((err: unknown) => log.error({ err }, 'visitors rollup failed')), 30_000)
  ;(boot as { unref?: () => void }).unref?.()
}
