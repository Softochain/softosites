// The tracker's endpoint, mounted under /api by modules/api:
//   POST /api/visitors/hit   one page view, event or heartbeat (text/plain JSON from navigator.sendBeacon)
//   GET  /api/visitors/t.js  the tracker script (small, cached; see tracker.ts)
// Always `Cache-Control: no-store` on the hit; it answers 204 whether the hit was kept or dropped (bots, unknown hosts,
// tracking switched off), so the response tells a scraper nothing. Errors in the request itself get 400 / 413 / 429.
import { Hono } from 'hono'
import { createLogger } from '@shopnex/log'
import { isMultiTenant, resolveStorefrontShop } from '@shopnex/tenancy'
import { lookupGeo } from './geoip'
import { markTouched, startJobs } from './jobs'
import { current, ping, touch } from './live'
import { perIp, perVisitor } from './rate-limit'
import { MAX_BODY_BYTES, classifySource, clientIp, hostOf, maskIp, parseBody } from './request'
import { getSettings } from './settings'
import { enqueue } from './store'
import { TRACKER_JS, TRACKER_VERSION } from './tracker'
import { isBot, parseUa } from './ua'

const log = createLogger('visitors')
startJobs()

// host (or publishable key) -> shop id, null when no live shop answers there
const SHOP_TTL_MS = 60_000
const shopCache = new Map<string, { at: number; shopId: string | null }>()

async function shopFor(headers: Headers, host: string): Promise<string | null> {
  const key = headers.get('x-shopnex-key') ? `k:${headers.get('x-shopnex-key')}` : `h:${host}`
  const hit = shopCache.get(key)
  if (hit && Date.now() - hit.at < SHOP_TTL_MS) return hit.shopId
  const res = await resolveStorefrontShop(headers)
  const shopId = res.ok ? res.shop.id : null
  if (shopCache.size > 20_000) shopCache.clear()
  shopCache.set(key, { at: Date.now(), shopId })
  return shopId
}

export const resetShopCache = () => shopCache.clear()

const stats = { kept: 0, bots: 0, limited: 0, invalid: 0, ignored: 0 }
export const ingestStats = () => ({ ...stats })

const api = new Hono()

api.post('/visitors/hit', async (c) => {
  c.header('cache-control', 'no-store')
  const done = () => c.body(null, 204)
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) return (stats.invalid++, c.body(null, 413))
  const raw = await c.req.text()
  if (raw.length > MAX_BODY_BYTES) return (stats.invalid++, c.body(null, 413))
  const body = parseBody(raw)
  if (!body) return (stats.invalid++, c.body(null, 400))

  const headers = c.req.raw.headers
  const ua = c.req.header('user-agent') ?? ''
  if (body.d || isBot(ua)) return (stats.bots++, done())

  const ip = clientIp(headers)
  const now = Date.now()
  if (!perIp.take(ip ?? 'no-ip', now) || !perVisitor.take(body.v, now)) return (stats.limited++, c.body(null, 429))

  const host = hostOf(headers)
  let url: URL
  try {
    url = new URL(body.u)
  } catch {
    return (stats.invalid++, c.body(null, 400))
  }
  // a page of another site cannot be counted on this one: the page must be on the site the browser says it posts from
  // (Origin), or on the requested host when there is no Origin. In single mode the API may sit on its own host (dev).
  const pageHost = url.hostname.toLowerCase()
  const origin = c.req.header('origin')
  let originHost: string | null = null
  try {
    originHost = origin && origin !== 'null' ? new URL(origin).hostname.toLowerCase() : null
  } catch {
    originHost = '?'
  }
  const sameSite = originHost ? originHost === pageHost : !isMultiTenant || pageHost === host
  if (!sameSite || !/^https?:$/.test(url.protocol)) return (stats.invalid++, c.body(null, 400))

  try {
    const shopId = await shopFor(headers, host)
    if (!shopId) return (stats.ignored++, done())
    const settings = await getSettings(shopId)
    if (!settings.enabled) return (stats.ignored++, done())

    if (body.k === 'ping') {
      ping(shopId, body.v, body.s, now)
      return done()
    }

    const geo = lookupGeo(ip)
    const dev = parseUa(ua, body.h === 1)
    let src = classifySource(url, body.r ?? null, host)
    // moving between pages of the shop keeps where the visit came from
    const prev = current(shopId, body.v)
    if (src.source === 'Direct' && !src.refHost && prev && prev.sessionId === body.s)
      src = { ...src, source: prev.source, campaign: prev.campaign, refHost: prev.refHost }
    const shownIp = ip && settings.maskIp ? maskIp(ip) : ip
    const [sw, sh] = body.w ? body.w.split('x').map(Number) : [null, null]
    const path = (url.pathname + url.search).slice(0, 1000)
    const clamp = (n: number | null | undefined) => (n == null ? null : Math.min(n, 32767))

    enqueue({
      shopId,
      ts: new Date(now),
      kind: body.k,
      event: body.k === 'ev' ? (body.e ?? 'event') : null,
      value: body.k === 'ev' ? (body.m ?? null) : null,
      visitorId: body.v,
      sessionId: body.s,
      path,
      title: body.t ?? null,
      referrer: body.r ? body.r.slice(0, 1000) : null,
      refHost: src.refHost,
      source: src.source,
      medium: src.medium,
      campaign: src.campaign,
      term: src.term,
      content: src.content,
      clickId: src.clickId,
      ip: shownIp,
      country: geo.country,
      region: geo.region,
      city: geo.city,
      lat: geo.lat,
      lon: geo.lon,
      device: dev.device,
      os: dev.os,
      browser: dev.browser,
      screenW: clamp(sw),
      screenH: clamp(sh),
      lang: body.l ?? null,
      cartId: body.c ?? null,
    })
    touch(
      shopId,
      {
        visitorId: body.v,
        sessionId: body.s,
        ip: shownIp,
        country: geo.country,
        region: geo.region,
        city: geo.city,
        lat: geo.lat,
        lon: geo.lon,
        device: dev.device,
        os: dev.os,
        browser: dev.browser,
        path: body.k === 'pv' ? path : (prev?.path ?? path),
        title: body.k === 'pv' ? (body.t ?? null) : (prev?.title ?? body.t ?? null),
        source: src.source,
        refHost: src.refHost,
        campaign: src.campaign,
      },
      now,
      body.k === 'pv',
    )
    void markTouched(shopId, new Date(now))
    stats.kept++
    return done()
  } catch (err) {
    log.error({ err }, 'visitor hit failed')
    return done()
  }
})

api.get('/visitors/t.js', (c) => {
  return c.body(TRACKER_JS, 200, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'public, max-age=3600',
    etag: `"${TRACKER_VERSION}"`,
    'cross-origin-resource-policy': 'cross-origin',
    'x-content-type-options': 'nosniff',
  })
})

export const visitorsRoutes = api
