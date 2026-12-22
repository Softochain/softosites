import { eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { visitorSettings } from './visitors.schema'

export interface Settings {
  enabled: boolean
  maskIp: boolean
  retentionDays: number
  timezone: string
}

export const DEFAULT_SETTINGS: Settings = { enabled: true, maskIp: false, retentionDays: 30, timezone: 'Asia/Dhaka' }
export const MIN_RETENTION_DAYS = 2
export const MAX_RETENTION_DAYS = 400

const cache = new Map<string, { at: number; value: Settings }>()
const TTL_MS = 30_000

export async function getSettings(shopId: string): Promise<Settings> {
  const hit = cache.get(shopId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const [row] = await db.select().from(visitorSettings).where(eq(visitorSettings.shopId, shopId)).limit(1)
  const value: Settings = row
    ? { enabled: row.enabled, maskIp: row.maskIp, retentionDays: row.retentionDays, timezone: row.timezone }
    : { ...DEFAULT_SETTINGS }
  cache.set(shopId, { at: Date.now(), value })
  return value
}

export function isTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export async function saveSettings(shopId: string, patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings(shopId)), ...patch }
  await db
    .insert(visitorSettings)
    .values({ shopId, ...next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: visitorSettings.shopId, set: { ...next, updatedAt: new Date() } })
  cache.delete(shopId)
  return getSettings(shopId)
}

export const resetSettingsCache = () => cache.clear()
