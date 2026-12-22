// Tells the storefront (templates/storefront) to drop its cached pages for a shop, so a change in the admin shows on the
// next visit instead of after the cache expires. The storefront keeps rendered pages in memory (src/core/page-cache.ts)
// and answers POST /shopnex/cache/purge with the shared token; this side calls it after any write.
//
// - Where: STOREFRONT_INTERNAL_URL, else http://127.0.0.1:$STOREFRONT_PORT (the container runs both, deploy/start.sh),
//   else STOREFRONT_URL (`pnpm dev`). None: nothing is sent, and pages refresh when their cache time runs out.
// - Token: STOREFRONT_PURGE_TOKEN, else derived from SHOPNEX_SECRET (both processes have it), so no new setting is needed.
// - Calls are debounced per shop (a bulk edit is one purge) and never fail the write that caused them.
import { createHash } from 'node:crypto'

const DEBOUNCE_MS = 300

/** The token both sides compute; null when neither variable is set (purging is then off) */
export function storefrontPurgeToken(env: Record<string, string | undefined> = process.env): string | null {
  if (env.STOREFRONT_PURGE_TOKEN) return env.STOREFRONT_PURGE_TOKEN
  if (!env.SHOPNEX_SECRET) return null
  return createHash('sha256').update(`shopnex-storefront-purge:${env.SHOPNEX_SECRET}`).digest('hex')
}

export function storefrontPurgeUrl(env: Record<string, string | undefined> = process.env): string | null {
  const base =
    env.STOREFRONT_INTERNAL_URL ||
    (env.STOREFRONT_PORT ? `http://127.0.0.1:${env.STOREFRONT_PORT}` : '') ||
    env.STOREFRONT_URL ||
    ''
  if (!base) return null
  try {
    return new URL('/shopnex/cache/purge', base).href
  } catch {
    return null
  }
}

type Send = (url: string, init: RequestInit) => Promise<unknown>

const PURGER = Symbol.for('shopnex.rpc.storefront-purge')
interface PurgerState {
  timers: Map<string, ReturnType<typeof setTimeout>>
  send: Send
}
const state = () =>
  ((globalThis as Record<symbol, PurgerState | undefined>)[PURGER] ??= {
    timers: new Map(),
    send: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(3000) }),
  })

/** For tests: replace how the request is sent */
export function setStorefrontPurgeSender(send: Send) {
  state().send = send
}

/** Sends the purge for one shop now. Resolves false when purging is off or the storefront did not answer. */
export async function purgeStorefrontNow(shopId: string, env: Record<string, string | undefined> = process.env) {
  const url = storefrontPurgeUrl(env)
  const token = storefrontPurgeToken(env)
  if (!url || !token) return false
  try {
    await state().send(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ shopId }),
    })
    return true
  } catch (error) {
    // The storefront may be restarting; its cache times out on its own
    console.warn('[storefront-purge] could not reach the storefront:', error instanceof Error ? error.message : error)
    return false
  }
}

/** Purges a shop's cached storefront pages shortly after a change (debounced per shop) */
export function purgeStorefront(shopId: string) {
  const { timers } = state()
  const pending = timers.get(shopId)
  if (pending) clearTimeout(pending)
  const timer = setTimeout(() => {
    timers.delete(shopId)
    void purgeStorefrontNow(shopId)
  }, DEBOUNCE_MS)
  // Never keeps a process (a script, a test) alive
  timer.unref?.()
  timers.set(shopId, timer)
}
