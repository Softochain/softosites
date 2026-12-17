// Background upkeep: mark ended trials `expired`, purge shops terminated more than 30 days ago. The storefront gate does not
// depend on it (a trial past its end is refused either way); it keeps the stored status and the purge honest.
import { createLogger } from '@shopnex/log'
import { purgeTerminated, sweepExpired } from './lifecycle'

const log = createLogger('softochain')
const INTERVAL_MS = 5 * 60 * 1000
const GLOBAL = Symbol.for('softochain.sweeper')

export async function runSweep() {
  const expired = await sweepExpired()
  const purged = await purgeTerminated()
  if (expired || purged) log.info({ expired, purged }, 'softochain sweep')
  return { expired, purged }
}

/** Starts the interval once per process (also across dev reloads). Off with SOFTOCHAIN_SWEEPER=off. */
export function startSweeper() {
  const g = globalThis as Record<symbol, unknown>
  if (g[GLOBAL] || process.env.SOFTOCHAIN_SWEEPER === 'off') return
  g[GLOBAL] = setInterval(() => {
    runSweep().catch((err: unknown) => log.error({ err }, 'softochain sweep failed'))
  }, INTERVAL_MS)
  ;(g[GLOBAL] as { unref?: () => void }).unref?.()
}
