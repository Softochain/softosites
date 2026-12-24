// Cost guard for the chat builder, on top of the plan's daily AI quota (ai.meter): a message is an AI run, so it needs a
// logged-in owner/admin (the router already requires that) and is also capped per user and per network, so a stolen
// session or a script cannot burn credits fast. In memory, per process: a restart clears it, which is enough to slow abuse.
//   per user      BUILDER_RATE_PER_USER (default 12) messages per 10 minutes, one running at a time
//   per address   BUILDER_RATE_PER_IP   (default 40) messages per hour
// The address comes from CLIENT_IP_HEADER like sign-up (a header with a chain is never trusted); without one only the
// per-user cap applies.
import { clientIp } from '@shopnex/auth'

const positive = (v: string | undefined, d: number) => {
  const n = Number.parseInt(v ?? '', 10)
  return Number.isFinite(n) && n > 0 ? n : d
}
export const perUser = () => positive(process.env.BUILDER_RATE_PER_USER, 12)
export const perIp = () => positive(process.env.BUILDER_RATE_PER_IP, 40)
const USER_WINDOW = 10 * 60_000
const IP_WINDOW = 60 * 60_000
const MAX_KEYS = 10_000

const hits = new Map<string, number[]>()
const running = new Set<string>()

function over(key: string, max: number, windowMs: number, now: number): number | null {
  if (hits.size > MAX_KEYS) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1]! > IP_WINDOW) hits.delete(k)
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  hits.set(key, list)
  return list.length >= max ? Math.ceil((list[0]! + windowMs - now) / 1000) : null
}

export type GuardResult = { ok: true; release: () => void } | { ok: false; reason: 'user' | 'ip' | 'busy'; retryAfterS: number }

/** Counts one AI run for this user and address, or says why not. Call release() when the run ends. */
export function takeBuilderRun(userId: string | null, headers: Headers, now = Date.now()): GuardResult {
  const uid = userId ?? 'anon'
  const ip = clientIp(headers)
  if (running.has(uid)) return { ok: false, reason: 'busy', retryAfterS: 5 }
  const u = over(`u:${uid}`, perUser(), USER_WINDOW, now)
  if (u !== null) return { ok: false, reason: 'user', retryAfterS: u }
  const i = ip ? over(`ip:${ip}`, perIp(), IP_WINDOW, now) : null
  if (i !== null) return { ok: false, reason: 'ip', retryAfterS: i }
  hits.get(`u:${uid}`)!.push(now)
  if (ip) (hits.get(`ip:${ip}`) ?? hits.set(`ip:${ip}`, []).get(`ip:${ip}`)!).push(now)
  running.add(uid)
  return { ok: true, release: () => void running.delete(uid) }
}

export const resetBuilderGuard = () => {
  hits.clear()
  running.clear()
}
