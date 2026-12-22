import { useEffect } from 'react'

/**
 * Registers the admin's service worker (public/sw.js), which makes the admin installable and shows an offline page when
 * there is no connection. Production builds only: in development it would serve stale modules. Its scope is the admin,
 * so storefront pages on the same host are never handled by it.
 */
export function useServiceWorker() {
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    // Without it the admin works the same, it just can't be installed or show the offline page
    navigator.serviceWorker.register('/sw.js', { scope: '/admin' }).catch(() => {})
  }, [])
}
