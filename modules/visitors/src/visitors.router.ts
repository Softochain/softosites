// Admin routes of visitor analytics (Admin → Visitors). Every query is scoped to the caller's shop from the session; a
// shop id is never taken from the input. Staff see full IPs unless the shop masks them; members (not owner/admin) always
// see masked IPs. Settings are for the owner and admins.
import { ORPCError } from '@orpc/server'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import { geoInfo } from './geoip'
import { localDay, rollupDay } from './jobs'
import { snapshot, stream, type LiveSnapshot } from './live'
import { maskIp } from './request'
import { MAX_RETENTION_DAYS, MIN_RETENTION_DAYS, getSettings, isTimezone, saveSettings } from './settings'
import { TRACKER_BYTES } from './tracker'

const { admin, shopManager } = createProcedures()

type Row = Record<string, unknown>
const rows = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Row[] }).rows
const num = (v: unknown) => (v == null ? 0 : Number(v))

type Viewer = { shop: { id: string }; role: string | null; superAdmin: boolean }
const seesFullIp = (ctx: Viewer, maskSetting: boolean) =>
  !maskSetting && (ctx.superAdmin || ctx.role === 'owner' || ctx.role === 'admin')

function forViewer(snap: LiveSnapshot, full: boolean): LiveSnapshot {
  if (full) return snap
  return { ...snap, visitors: snap.visitors.map((v) => ({ ...v, ip: v.ip ? maskIp(v.ip) : null })) }
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const range = z.object({ from: day.optional(), to: day.optional() })

/** The asked range, defaulting to the last 30 days in the shop's timezone; at most 400 days */
async function resolveRange(shopId: string, input: { from?: string; to?: string }) {
  const { timezone } = await getSettings(shopId)
  const today = localDay(new Date(), timezone)
  const to = input.to ?? today
  const from = input.from ?? localDay(new Date(Date.now() - 29 * 86_400_000), timezone)
  if (from > to) throw new ORPCError('BAD_REQUEST', { message: '`from` is after `to`' })
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw new ORPCError('BAD_REQUEST', { message: 'At most 400 days' })
  return { from, to, today, timezone }
}

// today's rollup is refreshed on read, at most once a minute per shop
const refreshed = new Map<string, number>()
async function freshToday(shopId: string, today: string, to: string) {
  if (to < today) return
  const key = `${shopId}:${today}`
  if (Date.now() - (refreshed.get(key) ?? 0) < 60_000) return
  refreshed.set(key, Date.now())
  if (refreshed.size > 10_000) refreshed.clear()
  const { flush } = await import('./store')
  await flush()
  await rollupDay(shopId, today)
}

const DIMS = ['page', 'source', 'campaign', 'country', 'device', 'browser', 'os', 'event'] as const

const live = admin.handler(async function* ({ context, signal }) {
  const settings = await getSettings(context.shop.id)
  const full = seesFullIp(context, settings.maskIp)
  for await (const snap of stream(context.shop.id, signal)) yield forViewer(snap, full)
})

const liveSnapshot = admin.handler(async ({ context }) => {
  const settings = await getSettings(context.shop.id)
  return forViewer(await snapshot(context.shop.id), seesFullIp(context, settings.maskIp))
})

const overview = admin.input(range).handler(async ({ context, input }) => {
  const shopId = context.shop.id
  const r = await resolveRange(shopId, input)
  await freshToday(shopId, r.today, r.to)
  const series = await rows(sql`
    select to_char(day, 'YYYY-MM-DD') as day, pageviews, visitors, sessions from visitor_daily
    where shop_id = ${shopId} and dim = '' and key = '' and day between ${r.from}::date and ${r.to}::date
    order by day`)
  const { retentionDays } = await getSettings(shopId)
  // unique visitors and sessions over the whole range come from raw hits while the range is within retention
  const fromTs = sql`(${r.from}::date::timestamp at time zone ${r.timezone})`
  const toTs = sql`((${r.to}::date + 1)::timestamp at time zone ${r.timezone})`
  const exact = Date.parse(r.from) >= Date.now() - (retentionDays - 1) * 86_400_000
  let visitors: number
  let sessions: number
  if (exact) {
    const [u] = await rows(sql`
      select count(distinct visitor_id)::int as visitors, count(distinct session_id)::int as sessions
      from visitor_hits where shop_id = ${shopId} and ts >= ${fromTs} and ts < ${toTs}`)
    visitors = num(u?.visitors)
    sessions = num(u?.sessions)
  } else {
    visitors = series.reduce((a, s) => a + num(s.visitors), 0)
    sessions = series.reduce((a, s) => a + num(s.sessions), 0)
  }
  const pageviews = series.reduce((a, s) => a + num(s.pageviews), 0)
  // bounce: sessions with a single page view (raw data only)
  const [b] = exact
    ? await rows(sql`
      select count(*) filter (where pv = 1)::int as single, count(*)::int as total from (
        select session_id, count(*) filter (where kind = 'pv') as pv from visitor_hits
        where shop_id = ${shopId} and ts >= ${fromTs} and ts < ${toTs} group by session_id) x`)
    : [undefined]
  const [conv] = await rows(sql`
    select count(*)::int as orders, coalesce(sum(total_cents), 0)::bigint as revenue from visitor_conversions
    where shop_id = ${shopId} and ordered_at >= ${fromTs} and ordered_at < ${toTs}`)
  return {
    from: r.from,
    to: r.to,
    timezone: r.timezone,
    exactUniques: exact,
    totals: {
      pageviews,
      visitors,
      sessions,
      bounceRate: b && num(b.total) ? num(b.single) / num(b.total) : null,
      orders: num(conv?.orders),
      revenueCents: num(conv?.revenue),
      conversionRate: sessions ? num(conv?.orders) / sessions : null,
    },
    series: series.map((s) => ({ day: String(s.day), pageviews: num(s.pageviews), visitors: num(s.visitors), sessions: num(s.sessions) })),
  }
})

const breakdown = admin
  .input(range.extend({ dim: z.enum(DIMS), limit: z.number().int().min(1).max(100).default(20) }))
  .handler(async ({ context, input }) => {
    const shopId = context.shop.id
    const r = await resolveRange(shopId, input)
    await freshToday(shopId, r.today, r.to)
    const list = await rows(sql`
      select key, sum(pageviews)::int as pageviews, sum(visitors)::int as visitors, sum(sessions)::int as sessions
      from visitor_daily where shop_id = ${shopId} and dim = ${input.dim} and day between ${r.from}::date and ${r.to}::date
      group by key order by ${input.dim === 'page' || input.dim === 'event' ? sql`2` : sql`4`} desc, key limit ${input.limit}`)
    return {
      dim: input.dim,
      // visitors and sessions are summed per day: a visitor on two days counts twice
      rows: list.map((x) => ({ key: String(x.key), pageviews: num(x.pageviews), visitors: num(x.visitors), sessions: num(x.sessions) })),
    }
  })

const conversions = admin
  .input(range.extend({ limit: z.number().int().min(1).max(100).default(20) }))
  .handler(async ({ context, input }) => {
    const shopId = context.shop.id
    const r = await resolveRange(shopId, input)
    const fromTs = sql`(${r.from}::date::timestamp at time zone ${r.timezone})`
    const toTs = sql`((${r.to}::date + 1)::timestamp at time zone ${r.timezone})`
    const bySource = await rows(sql`
      select source, count(*)::int as orders, coalesce(sum(total_cents), 0)::bigint as revenue from visitor_conversions
      where shop_id = ${shopId} and ordered_at >= ${fromTs} and ordered_at < ${toTs}
      group by source order by 2 desc limit 20`)
    const byCampaign = await rows(sql`
      select campaign, count(*)::int as orders, coalesce(sum(total_cents), 0)::bigint as revenue from visitor_conversions
      where shop_id = ${shopId} and campaign is not null and ordered_at >= ${fromTs} and ordered_at < ${toTs}
      group by campaign order by 2 desc limit 20`)
    const recent = await rows(sql`
      select vc.order_id, o.order_number, vc.source, vc.campaign, vc.total_cents, vc.currency, vc.ordered_at
      from visitor_conversions vc join orders o on o.id = vc.order_id and o.shop_id = vc.shop_id
      where vc.shop_id = ${shopId} and vc.ordered_at >= ${fromTs} and vc.ordered_at < ${toTs}
      order by vc.ordered_at desc limit ${input.limit}`)
    return {
      bySource: bySource.map((x) => ({ source: String(x.source), orders: num(x.orders), revenueCents: num(x.revenue) })),
      byCampaign: byCampaign.map((x) => ({ campaign: String(x.campaign), orders: num(x.orders), revenueCents: num(x.revenue) })),
      recent: recent.map((x) => ({
        orderId: String(x.order_id),
        orderNumber: x.order_number == null ? null : String(x.order_number),
        source: String(x.source),
        campaign: x.campaign == null ? null : String(x.campaign),
        totalCents: num(x.total_cents),
        currency: x.currency == null ? null : String(x.currency),
        orderedAt: new Date(x.ordered_at as string).toISOString(),
      })),
    }
  })

const settingsOutput = z.object({
  enabled: z.boolean(),
  maskIp: z.boolean(),
  retentionDays: z.number(),
  timezone: z.string(),
})

const getSettingsRoute = admin.handler(async ({ context }) => ({
  ...(await getSettings(context.shop.id)),
  geo: geoInfo(),
  trackerBytes: TRACKER_BYTES,
}))

const updateSettings = shopManager
  .input(
    z.object({
      enabled: z.boolean().optional(),
      maskIp: z.boolean().optional(),
      retentionDays: z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS).optional(),
      timezone: z.string().max(64).refine(isTimezone, 'Unknown timezone').optional(),
    }),
  )
  .output(settingsOutput)
  .handler(async ({ context, input }) => saveSettings(context.shop.id, input))

export const visitorsRouter = {
  live,
  liveSnapshot,
  overview,
  breakdown,
  conversions,
  settings: getSettingsRoute,
  updateSettings,
}
