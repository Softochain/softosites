// The platform line under every email the layout wraps ("Sent with SoftoSites by SoftoChain"). Configurable on the
// server: PLATFORM_POWERED_BY (empty or "off" hides it) and PLATFORM_URL (where its link goes; https only).

export type PlatformScope = { powered_by: string; url: string }

export const DEFAULT_POWERED_BY = 'SoftoSites by SoftoChain'
export const DEFAULT_PLATFORM_URL = 'https://softochain.com'

export function platformScope(env: Record<string, string | undefined> = process.env): PlatformScope {
  const raw = env.PLATFORM_POWERED_BY
  const powered = raw === undefined ? DEFAULT_POWERED_BY : raw.trim().slice(0, 80)
  let url = DEFAULT_PLATFORM_URL
  const u = env.PLATFORM_URL?.trim()
  if (u) {
    try {
      if (new URL(u).protocol === 'https:') url = u
    } catch {
      /* keep the default */
    }
  }
  return { powered_by: powered.toLowerCase() === 'off' ? '' : powered, url }
}
