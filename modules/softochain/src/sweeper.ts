// Background upkeep: mark ended trials `expired`, purge unpaid previews 14 days after their trial ended and shops
// terminated more than 30 days ago (with their uploaded files), and drop old usage, nonce, SSO token and idempotency rows.
// The storefront gate does not depend on it (a trial past its end is refused either way); it keeps the stored status, the
// purge and the table sizes honest.
import { lt } from 'drizzle-orm'
import { db, tryWithAdvisoryLock } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { deleteStorage, pruneUsage, purgeExpiredPreviews, purgeTerminated, sweepExpired } from './lifecycle'
import { resumeStaleBuilds } from './site-build'
import { softochainIdempotency, softochainNonces, softochainSsoTokens } from './softochain.schema'

const log = createLogger('softochain')
const INTERVAL_MS = 5 * 60 * 1000
const GLOBAL = Symbol.for('softochain.sweeper')
/** M7: every server process starts a sweeper; this lock lets one of them run a sweep at a time and the others skip */
export const SWEEP_LOCK_KEY = 0x5c5eeb01
const IDEMPOTENCY_KEEP_MS = 24 * 60 * 60 * 1000

export type SweepResult = { skipped: boolean; expired: number; purged: number; previewsPurged: number; usagePruned: number; filesFailed: number }

export async function runSweep(now = new Date()): Promise<SweepResult> {
  const result = await tryWithAdvisoryLock(SWEEP_LOCK_KEY, async () => {
    // The database part in one transaction; files are deleted only after it committed
    const { expired, purged, previews, usagePruned } = await db.transaction(async (tx) => {
      const expired = await sweepExpired(tx, now)
      const purged = await purgeTerminated(tx, now)
      const previews = await purgeExpiredPreviews(tx, now)
      const usagePruned = await pruneUsage(tx, now)
      await tx.delete(softochainNonces).where(lt(softochainNonces.expiresAt, now))
      await tx.delete(softochainSsoTokens).where(lt(softochainSsoTokens.expiresAt, now))
      await tx.delete(softochainIdempotency).where(lt(softochainIdempotency.createdAt, new Date(now.getTime() - IDEMPOTENCY_KEEP_MS)))
      return { expired, purged, previews, usagePruned }
    })
    const filesFailed = await deleteStorage([...purged, ...previews])
    // AI site builds whose process died start again (A4); a failure here never stops the sweep
    await resumeStaleBuilds(now).catch((err: unknown) => log.error({ err }, 'softochain sweep: resuming site builds failed'))
    return { skipped: false, expired, purged: purged.length, previewsPurged: previews.length, usagePruned, filesFailed }
  })
  if (!result.ran) return { skipped: true, expired: 0, purged: 0, previewsPurged: 0, usagePruned: 0, filesFailed: 0 }
  const r = result.value
  if (r.expired || r.purged || r.previewsPurged || r.usagePruned) log.info(r, 'softochain sweep')
  if (r.filesFailed) log.warn({ filesFailed: r.filesFailed }, 'softochain sweep: some files of purged shops could not be deleted')
  return r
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
