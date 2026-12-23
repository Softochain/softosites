// The tracking runtime (window.softoTrack → GA4, GTM, Meta, TikTok), loaded on pages where the shop turned tracking on (core/marketing)
import type { APIRoute } from 'astro'
import { readTrackScript } from '../../core/track-script'

export const GET: APIRoute = ({ url }) => {
  try {
    return new Response(readTrackScript(), {
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control':
          url.searchParams.has('v') && !import.meta.env.DEV ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    })
  } catch {
    return new Response('Not found', { status: 404 })
  }
}
