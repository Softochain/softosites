// SoftoSites admin service worker (installable admin). Hand-written, no build step; registered by the admin in
// production only (src/lib/service-worker.ts) and served with Cache-Control: no-cache (server.mjs) so updates land.
//
// - Built assets (/assets/*, content-hashed) and fonts: cache first, fetched once and kept.
// - Admin pages (navigations under /admin): network first; offline, the offline page instead. Pages are never stored:
//   they are rendered with the signed-in shop's data.
// - Never cached: the API (/api/*), server functions (/_serverFn/*), the checkout, other sites, and anything that is
//   not a GET. Those requests are not touched at all and go straight to the network.
//
// Bump VERSION when this file's caching changes: activate deletes every cache of an older version.
const VERSION = 'v1'
const PREFIX = 'softosites-admin-'
const SHELL_CACHE = `${PREFIX}shell-${VERSION}`
const ASSET_CACHE = `${PREFIX}assets-${VERSION}`
const OFFLINE_URL = '/offline.html'
// The app shell that has no hashed name: what the offline page and the install prompt need
const SHELL = [OFFLINE_URL, '/favicon.svg', '/manifest.webmanifest', '/pwa/icon-192.png', '/pwa/icon-512.png']
// Hashed assets of old deployments pile up: keep the newest this many
const MAX_ASSETS = 300

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(PREFIX) && key !== SHELL_CACHE && key !== ASSET_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

/** Requests this worker must never answer from or put in a cache */
function bypass(request, url) {
  if (request.method !== 'GET') return true
  if (url.origin !== self.location.origin) return true
  return /^\/(api|_serverFn|checkout)(\/|$)/.test(url.pathname)
}

const isAdminPage = (url) => url.pathname === '/admin' || url.pathname.startsWith('/admin/')
const isAsset = (url) => url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/')

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (bypass(request, url)) return

  if (request.mode === 'navigate') {
    if (!isAdminPage(url)) return
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE })))
    return
  }

  if (isAsset(url)) {
    event.respondWith(cacheFirst(request))
    return
  }

  if (SHELL.includes(url.pathname)) {
    // Fresh when online, the stored copy offline
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(request, { cacheName: SHELL_CACHE }).then((hit) => hit ?? Response.error()),
      ),
    )
  }
})

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE)
  const hit = await cache.match(request)
  if (hit) return hit
  const response = await fetch(request)
  // Only whole, same-origin answers (no errors, partial content or opaque responses)
  if (response.status === 200 && response.type === 'basic') {
    await cache.put(request, response.clone())
    void trim(cache)
  }
  return response
}

async function trim(cache) {
  const keys = await cache.keys()
  // Oldest first (insertion order)
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((key) => cache.delete(key)))
}
