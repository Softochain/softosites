// SoftoChain: the platform's name and logo in the admin (sign-in, setup, sidebar, page titles, favicon).
// Set on the server with PLATFORM_NAME, PLATFORM_LOGO_URL and PLATFORM_FAVICON; defaults are "SoftoSites by SoftoChain"
// and the SoftoChain mark (public/brand). Only what people see changes: package names and internal identifiers stay as upstream named them.
import { useRouterState } from '@tanstack/react-router'
import { publicFn } from './server-fn'

export type Brand = { name: string; logoUrl: string | null; faviconUrl: string }

export const DEFAULT_BRAND: Brand = {
  name: 'SoftoSites by SoftoChain',
  logoUrl: '/brand/softochain-mark.svg',
  faviconUrl: '/favicon.svg',
}

/** https:// or a same-site path; anything else (javascript:, data:, http:) falls back to the default */
export function safeAssetUrl(value: string | undefined): string | null {
  const v = value?.trim()
  if (!v) return null
  if (v.startsWith('/') && !v.startsWith('//')) return v
  try {
    return new URL(v).protocol === 'https:' ? v : null
  } catch {
    return null
  }
}

export function brandFromEnv(env: Record<string, string | undefined>): Brand {
  const name = env.PLATFORM_NAME?.trim().slice(0, 60)
  return {
    name: name || DEFAULT_BRAND.name,
    logoUrl: safeAssetUrl(env.PLATFORM_LOGO_URL) ?? DEFAULT_BRAND.logoUrl,
    faviconUrl: safeAssetUrl(env.PLATFORM_FAVICON) ?? DEFAULT_BRAND.faviconUrl,
  }
}

// Public on purpose: the sign-in page needs it before anyone is signed in, and it holds no secret
export const getBrand = publicFn({ method: 'GET' }).handler(() => brandFromEnv(process.env))

/** The brand the root route loaded (the default until it has) */
export function useBrand(): Brand {
  return useRouterState({
    select: (s) => (s.matches[0]?.loaderData as { brand?: Brand } | undefined)?.brand ?? DEFAULT_BRAND,
  })
}
