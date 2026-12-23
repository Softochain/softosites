// Sends one stored event to its platform. Pure apart from `fetch`, which tests replace. A token goes in a header or
// the request body (GA4's api_secret has to be in the query string: its API takes it nowhere else), and error
// texts are cut and cleaned of it before they are stored, so it never lands in the database or a log.
import type { Credentials } from './settings'
import { ga4Body, metaBody, tiktokBody, type TrackedEvent } from './events'
import type { Platform } from './marketing.schema'

export const META_API_VERSION = 'v21.0'
export const TIMEOUT_MS = 10_000

export type SendResult = {
  ok: boolean
  status: number | null
  error: string | null
  /** false: retrying will not help (bad token, bad request); the event fails at once */
  retry: boolean
  /** The platform's own validation report (GA4 debug, Meta test), for the "test event" button */
  detail?: unknown
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export type Request = { url: string; headers: Record<string, string>; body: unknown }

/** Builds the HTTP request for a platform, or says why it cannot be sent */
export function buildRequest(platform: Platform, event: TrackedEvent, creds: Credentials, opts: { test?: boolean } = {}): Request | { skip: string } {
  const { config } = creds
  if (platform === 'meta') {
    if (!config.meta.enabled || !config.meta.serverSide || !config.meta.pixelId) return { skip: 'Meta server-side events are off' }
    if (!creds.metaAccessToken) return { skip: 'No Meta access token' }
    const testEventCode = opts.test ? config.meta.testEventCode || undefined : undefined
    return {
      url: `https://graph.facebook.com/${META_API_VERSION}/${config.meta.pixelId}/events`,
      headers: { 'content-type': 'application/json' },
      body: { ...metaBody(event, { testEventCode }), access_token: creds.metaAccessToken },
    }
  }
  if (platform === 'tiktok') {
    if (!config.tiktok.enabled || !config.tiktok.serverSide || !config.tiktok.pixelId) return { skip: 'TikTok server-side events are off' }
    if (!creds.tiktokAccessToken) return { skip: 'No TikTok access token' }
    const testEventCode = opts.test ? config.tiktok.testEventCode || undefined : undefined
    return {
      url: 'https://business-api.tiktok.com/open_api/v1.3/event/track/',
      headers: { 'content-type': 'application/json', 'access-token': creds.tiktokAccessToken },
      body: tiktokBody(event, { pixelId: config.tiktok.pixelId, testEventCode }),
    }
  }
  if (!config.ga4.enabled || !config.ga4.serverSide || !config.ga4.measurementId) return { skip: 'GA4 server-side events are off' }
  if (!creds.ga4ApiSecret) return { skip: 'No GA4 API secret' }
  const path = opts.test ? 'debug/mp/collect' : 'mp/collect'
  const query = new URLSearchParams({ measurement_id: config.ga4.measurementId, api_secret: creds.ga4ApiSecret })
  return { url: `https://www.google-analytics.com/${path}?${query}`, headers: { 'content-type': 'application/json' }, body: ga4Body(event) }
}

/** Removes every secret from a text before it is stored or shown */
export function scrub(text: string, creds: Credentials) {
  let out = text
  for (const secret of [creds.metaAccessToken, creds.ga4ApiSecret, creds.tiktokAccessToken]) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]')
  }
  return out.replace(/(access_token|api_secret|access-token)=([^&\s"]+)/gi, '$1=[redacted]').slice(0, 1000)
}

const retryable = (status: number) => status === 429 || status === 408 || status >= 500

export async function sendEvent(
  platform: Platform,
  event: TrackedEvent,
  creds: Credentials,
  opts: { test?: boolean; fetch?: FetchLike } = {},
): Promise<SendResult> {
  const request = buildRequest(platform, event, creds, opts)
  if ('skip' in request) return { ok: false, status: null, error: request.skip, retry: false }
  const doFetch = opts.fetch ?? (fetch as unknown as FetchLike)
  try {
    const res = await doFetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text().catch(() => '')
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (!res.ok) return { ok: false, status: res.status, error: scrub(text || `HTTP ${res.status}`, creds), retry: retryable(res.status), detail: json }
    // TikTok answers 200 with a non-zero code when it refused the event
    if (platform === 'tiktok' && json && typeof json === 'object' && 'code' in json && (json as { code: unknown }).code !== 0) {
      const code = (json as { code: number }).code
      return { ok: false, status: res.status, error: scrub(text, creds), retry: code === 40100 || code >= 50000, detail: json }
    }
    // GA4's debug endpoint lists what it would have rejected
    if (platform === 'ga4' && opts.test && json && typeof json === 'object') {
      const messages = (json as { validationMessages?: unknown[] }).validationMessages ?? []
      if (messages.length) return { ok: false, status: res.status, error: scrub(JSON.stringify(messages), creds), retry: false, detail: json }
    }
    return { ok: true, status: res.status, error: null, retry: false, detail: json }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, status: null, error: scrub(message, creds), retry: true }
  }
}
