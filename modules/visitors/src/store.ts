// Write path: hits are buffered in memory and written in multi-row inserts (every 2 s or 500 rows), so a traffic spike
// costs one insert per batch instead of one per page view. A crash loses at most the last ~2 s of hits.
import { db } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { visitorHits, type NewVisitorHit } from './visitors.schema'

const log = createLogger('visitors')
const FLUSH_MS = 2000
const MAX_BATCH = 500
/** Past this the buffer drops new hits instead of growing without bound (database down) */
const MAX_BUFFER = 50_000

let buffer: NewVisitorHit[] = []
let timer: ReturnType<typeof setTimeout> | null = null
let flushing: Promise<void> | null = null
let dropped = 0

export function enqueue(hit: NewVisitorHit) {
  if (buffer.length >= MAX_BUFFER) {
    dropped++
    return
  }
  buffer.push(hit)
  if (buffer.length >= MAX_BATCH) void flush()
  else if (!timer) {
    timer = setTimeout(() => void flush(), FLUSH_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
}

/** Writes everything buffered so far. Safe to call concurrently: callers share the running flush. */
export async function flush(): Promise<void> {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (flushing) {
    await flushing
    if (!buffer.length) return
  }
  flushing = (async () => {
    while (buffer.length) {
      const batch = buffer.splice(0, MAX_BATCH)
      try {
        await db.insert(visitorHits).values(batch)
      } catch (err) {
        log.error({ err, rows: batch.length }, 'visitor hits insert failed')
        // keep the rows for the next attempt unless the buffer is already full
        if (buffer.length + batch.length <= MAX_BUFFER) buffer.unshift(...batch)
        if (!timer) {
          timer = setTimeout(() => void flush(), FLUSH_MS * 5)
          ;(timer as { unref?: () => void }).unref?.()
        }
        break
      }
    }
  })()
  try {
    await flushing
  } finally {
    flushing = null
  }
  if (dropped) {
    log.warn({ dropped }, 'visitor hits dropped: buffer full')
    dropped = 0
  }
}

export const pending = () => buffer.length
