// Reading and saving a shop's marketing settings. Tokens are sealed with @shopnex/db/secrets (AES-256-GCM under the
// instance secret) and only ever leave this module as "is set" booleans; they are opened only to call a platform.
import { eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { marketingConfigSchema, readConfig, type MarketingConfig, type MarketingConfigInput } from './config'
import { marketingSettings } from './marketing.schema'

export const SECRET_FIELDS = ['metaAccessToken', 'ga4ApiSecret', 'tiktokAccessToken'] as const
export type SecretField = (typeof SECRET_FIELDS)[number]
/** undefined keeps the stored value, null removes it, a string replaces it */
export type SecretChanges = Partial<Record<SecretField, string | null>>

export type SettingsView = {
  config: MarketingConfig
  secrets: { meta: boolean; ga4: boolean; tiktok: boolean }
  updatedAt: Date | null
}

type Row = typeof marketingSettings.$inferSelect

// Per-process version per shop: the storefront page config is cached in memory and keyed by it
const versions = new Map<string, number>()
export const settingsVersion = (shopId: string) => versions.get(shopId) ?? 0
export const bumpVersion = (shopId: string) => void versions.set(shopId, settingsVersion(shopId) + 1)

const view = (row: Row | undefined): SettingsView => ({
  config: readConfig(row?.config),
  secrets: { meta: !!row?.metaAccessToken, ga4: !!row?.ga4ApiSecret, tiktok: !!row?.tiktokAccessToken },
  updatedAt: row?.updatedAt ?? null,
})

async function row(conn: Conn, shopId: string) {
  const [found] = await conn.select().from(marketingSettings).where(eq(marketingSettings.shopId, shopId))
  return found
}

export async function getSettings(conn: Conn, shopId: string): Promise<SettingsView> {
  return view(await row(conn, shopId))
}

export async function saveSettings(conn: Conn, shopId: string, input: MarketingConfigInput, secrets: SecretChanges = {}) {
  const config = marketingConfigSchema.parse(input)
  const sealed: Partial<Record<SecretField, string | null>> = {}
  for (const field of SECRET_FIELDS) {
    const value = secrets[field]
    if (value === undefined) continue
    const trimmed = value?.trim() ?? ''
    sealed[field] = trimmed ? encryptSecret(trimmed) : null
  }
  const now = new Date()
  const [saved] = await conn
    .insert(marketingSettings)
    .values({ shopId, config, ...sealed, updatedAt: now })
    .onConflictDoUpdate({ target: marketingSettings.shopId, set: { config, ...sealed, updatedAt: now } })
    .returning()
  bumpVersion(shopId)
  return view(saved)
}

/** The opened tokens, for the sender only. Never returned by a route, never logged */
export async function credentials(conn: Conn, shopId: string) {
  const found = await row(conn, shopId)
  const open = (v: string | null | undefined) => {
    if (!v) return null
    try {
      return decryptSecret(v)
    } catch {
      return null
    }
  }
  return {
    config: readConfig(found?.config),
    metaAccessToken: open(found?.metaAccessToken),
    ga4ApiSecret: open(found?.ga4ApiSecret),
    tiktokAccessToken: open(found?.tiktokAccessToken),
  }
}
export type Credentials = Awaited<ReturnType<typeof credentials>>
