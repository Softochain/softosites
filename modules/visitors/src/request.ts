// What a hit's request tells us: the visitor's real IP (behind our nginx only), the masked form, where they came from
// (UTM, ad click ids, referrer) and the validated body the tracker sent.
import { isIP } from 'node:net'
import { z } from 'zod'
import { ipBytes } from './geoip'

// ── client IP ────────────────────────────────────────────────────────────────────────────────────────────────────
// nginx (deploy/nginx/templates/proxy.inc.template) sets X-Real-IP to the connecting address and APPENDS it to
// X-Forwarded-For. Whatever a visitor writes into X-Forwarded-For stays on the left, so only the entries our own proxies
// added (the rightmost VISITORS_TRUSTED_HOPS, default 1) are believed. The app's port must only be reachable from the
// proxy (compose publishes it on 127.0.0.1); README explains the Cloudflare case (hops 2).
export function trustedHops(): number {
  const n = Number(process.env.VISITORS_TRUSTED_HOPS ?? 1)
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 1
}

const clean = (ip: string | undefined | null) => {
  const v = (ip ?? '').trim().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.)/i, '')
  return isIP(v) ? v : null
}

/** The visitor's address, or null when no trusted proxy said it (then nothing about IP or geo is stored) */
export function clientIp(headers: Headers, hops = trustedHops()): string | null {
  if (hops === 0) return null
  const forwarded = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (forwarded.length >= hops) return clean(forwarded[forwarded.length - hops])
  // nginx always overwrites X-Real-IP, so with one hop it is as good as the rightmost forwarded entry
  if (hops === 1) return clean(headers.get('x-real-ip'))
  return null
}

/** A private, loopback or link-local address: no geo, and the dashboard says "Local network" */
export function isPrivateIp(ip: string): boolean {
  const b = ipBytes(ip)
  if (!b) return true
  if (b.length === 4) {
    return b[0] === 10 || b[0] === 127 || b[0] === 0 || (b[0] === 172 && b[1]! >= 16 && b[1]! <= 31) || (b[0] === 192 && b[1] === 168) || (b[0] === 169 && b[1] === 254) || (b[0] === 100 && b[1]! >= 64 && b[1]! <= 127)
  }
  const first = (b[0]! << 8) | b[1]!
  return b.every((x, i) => (i < 15 ? x === 0 : x <= 1)) || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}

/** IPv4 keeps its first three parts (203.0.113.0), IPv6 its first three groups (2001:db8:85a3::) */
export function maskIp(ip: string): string {
  if (isIP(ip) === 4) return ip.replace(/\.\d+$/, '.0')
  const b = ipBytes(ip)
  if (!b) return ip
  const g = (i: number) => ((b[i]! << 8) | b[i + 1]!).toString(16)
  return `${g(0)}:${g(2)}:${g(4)}::`
}

// ── where the visitor came from ──────────────────────────────────────────────────────────────────────────────────
export type Source = {
  source: string
  medium: string | null
  campaign: string | null
  term: string | null
  content: string | null
  /** Which ad click id was on the landing URL (fbclid, ttclid, gclid…); the id itself is not kept */
  clickId: string | null
  refHost: string | null
}

const REFERRERS: [RegExp, string, string][] = [
  // before Google, whose pattern would also match
  [/(^|\.)(gemini\.google\.com|bard\.google\.com)$/, 'Gemini', 'ai'],
  [/(^|\.)google\.[a-z.]+$/, 'Google', 'organic'],
  [/(^|\.)bing\.com$/, 'Bing', 'organic'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo', 'organic'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo', 'organic'],
  [/(^|\.)yandex\.[a-z.]+$/, 'Yandex', 'organic'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'Facebook', 'social'],
  [/(^|\.)messenger\.com$/, 'Messenger', 'social'],
  [/(^|\.)instagram\.com$/, 'Instagram', 'social'],
  [/(^|\.)tiktok\.com$/, 'TikTok', 'social'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube', 'social'],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'X', 'social'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LinkedIn', 'social'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest', 'social'],
  [/(^|\.)reddit\.com$/, 'Reddit', 'social'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'WhatsApp', 'social'],
  [/(^|\.)(t\.me|telegram\.org)$/, 'Telegram', 'social'],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, 'ChatGPT', 'ai'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity', 'ai'],
]
const CLICK_IDS: [string, string, string][] = [
  ['fbclid', 'Facebook', 'paid'],
  ['ttclid', 'TikTok', 'paid'],
  ['gclid', 'Google', 'paid'],
  ['gbraid', 'Google', 'paid'],
  ['wbraid', 'Google', 'paid'],
  ['msclkid', 'Bing', 'paid'],
  ['twclid', 'X', 'paid'],
  ['li_fat_id', 'LinkedIn', 'paid'],
]
const cut = (s: string | null | undefined, n: number) => (s ? s.trim().slice(0, n) || null : null)

/** Source of a page view: UTM tags first, then an ad click id, then the referrer's site, else Direct */
export function classifySource(url: URL, referrer: string | null, ownHost: string): Source {
  const q = url.searchParams
  let refHost: string | null = null
  if (referrer) {
    try {
      refHost = new URL(referrer).hostname.toLowerCase().replace(/^www\./, '') || null
    } catch {
      refHost = null
    }
  }
  if (refHost && refHost === ownHost.replace(/^www\./, '')) refHost = null
  const clickId = CLICK_IDS.find(([k]) => q.has(k))
  const utmSource = cut(q.get('utm_source'), 100)
  const base = {
    medium: cut(q.get('utm_medium'), 100),
    campaign: cut(q.get('utm_campaign'), 150),
    term: cut(q.get('utm_term'), 150),
    content: cut(q.get('utm_content'), 150),
    clickId: clickId?.[0] ?? null,
    refHost: cut(refHost, 120),
  }
  if (utmSource) return { ...base, source: prettySource(utmSource) }
  if (clickId) return { ...base, source: clickId[1], medium: base.medium ?? clickId[2] }
  if (refHost) {
    const known = REFERRERS.find(([re]) => re.test(refHost))
    // Facebook's link shim (l.facebook.com, lm.facebook.com) and m.facebook.com are Facebook too
    return known ? { ...base, source: known[1], medium: base.medium ?? known[2] } : { ...base, source: refHost.slice(0, 100), medium: base.medium ?? 'referral' }
  }
  return { ...base, source: 'Direct' }
}

const PRETTY: Record<string, string> = { fb: 'Facebook', facebook: 'Facebook', ig: 'Instagram', instagram: 'Instagram', tiktok: 'TikTok', google: 'Google', youtube: 'YouTube', yt: 'YouTube', messenger: 'Messenger', whatsapp: 'WhatsApp', email: 'Email', newsletter: 'Email', sms: 'SMS' }
const prettySource = (s: string) => PRETTY[s.toLowerCase()] ?? s

// ── the tracker's body ───────────────────────────────────────────────────────────────────────────────────────────
// Short keys keep the beacon small. sendBeacon sends text/plain (no CORS preflight), so the body is parsed by hand.
export const MAX_BODY_BYTES = 4096
const id = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/)
export const hitBody = z.object({
  /** kind: pageview, event (a named action), ping (still on the page; updates live presence only) */
  k: z.enum(['pv', 'ev', 'ping']).default('pv'),
  /** full page URL (must be on the shop's own host) */
  u: z.string().max(2000),
  /** document.referrer */
  r: z.string().max(2000).optional().nullable(),
  /** anonymous visitor id (localStorage) and session id (sessionStorage, renewed after 30 min idle) */
  v: id,
  s: id,
  /** screen size "390x844" */
  w: z.string().regex(/^\d{2,5}x\d{2,5}$/).optional(),
  /** page title */
  t: z.string().max(300).optional(),
  /** event name for k=ev (add_to_cart, lead, purchase… see docs/softochain/TRACKING-EVENTS.md) */
  e: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
  /** event value in the shop's currency, minor units, for k=ev */
  m: z.number().int().min(0).max(1e12).optional(),
  /** the storefront cart id (localStorage shopnex-cart), to tie an order to its visit */
  c: z.string().uuid().optional(),
  /** touch screen (tells an iPad from a Mac) */
  h: z.literal(1).optional(),
  /** navigator.webdriver: automated browser, dropped */
  d: z.literal(1).optional(),
  /** browser language */
  l: z.string().max(20).optional(),
})
export type HitBody = z.infer<typeof hitBody>

export function parseBody(raw: string): HitBody | null {
  if (!raw || raw.length > MAX_BODY_BYTES) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = hitBody.safeParse(json)
  return parsed.success ? parsed.data : null
}

/** The request host (nginx sets X-Forwarded-Host to the visitor's host), lower case, no port */
export function hostOf(headers: Headers): string {
  return (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0]!.trim().split(':')[0]!.toLowerCase()
}
