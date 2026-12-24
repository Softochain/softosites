// The harness has no TanStack Start server functions: the brand comes from here instead of lib/brand's server call
export type Brand = { name: string; logoUrl: string | null; faviconUrl: string }
export const DEFAULT_BRAND: Brand = { name: 'SoftoSites by SoftoChain', logoUrl: null, faviconUrl: '/favicon.ico' }
export const useBrand = (): Brand => DEFAULT_BRAND
