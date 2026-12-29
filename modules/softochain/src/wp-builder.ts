// Hosted WordPress AI Builder backend: site-bound HMAC token mint/verify, per-token UTC-day and per-IP minute rate
// limits, strict body/URL validation, and Gemini -> Groq fallback via @shopnex/ai PlatformAi.
// Never logs secrets, tokens, prompts, system instructions, or raw upstream error bodies.
import { createHmac, hkdfSync } from 'node:crypto'
import { PlatformAi, PlatformAiError, platformAi } from '@shopnex/ai'
import { clientIp } from '@shopnex/auth'
import { createLogger } from '@shopnex/log'
import { sharedSecrets } from './config'
import { base64url, fromBase64url, safeEqualHex, sha256Hex } from './signing'

const log = createLogger('softochain.wp-builder')

export const WP_BUILDER_TOKEN_PREFIX = 'scwp_'
export const WP_BUILDER_KEY_SALT = 'softochain-key-derivation'
export const WP_BUILDER_KEY_INFO = 'softochain-wp-builder-v1'
export const WP_BUILDER_MAX_BODY_BYTES = 32 * 1024
export const WP_BUILDER_MAX_SYSTEM_CHARS = 16_000
export const WP_BUILDER_MAX_PROMPT_CHARS = 8_000
export const WP_BUILDER_MAX_URL_CHARS = 2_048
export const WP_BUILDER_MAX_TOKEN_CHARS = 2_048
export const WP_BUILDER_MAX_PLAN_CHARS = 64
export const WP_BUILDER_DEFAULT_DAILY_CAP = 20
export const WP_BUILDER_MIN_DAILY_CAP = 1
export const WP_BUILDER_MAX_DAILY_CAP = 500
export const WP_BUILDER_IP_PER_MINUTE = 20
export const WP_BUILDER_GEMINI_MODEL = 'gemini-3-flash-preview'
export const WP_BUILDER_GROQ_MODEL = 'openai/gpt-oss-120b'
export const WP_BUILDER_MAX_TOKENS = 8_192

const MINUTE_MS = 60_000
const MAX_RATE_BUCKETS = 10_000
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const SHA256_B64URL_LEN = 43

export type WpBuilderErrorStatus = 400 | 401 | 404 | 413 | 429 | 502 | 503

export class WpBuilderError extends Error {
  constructor(
    readonly status: WpBuilderErrorStatus,
    message: string,
    readonly retryAfterS?: number,
  ) {
    super(message)
  }
}

export interface WpBuilderTokenPayload {
  site: string
  exp: number
  dailyCap?: number
  plan?: string
}

export interface VerifiedWpBuilderToken {
  site: string
  exp: number
  dailyCap: number
  plan?: string
  tokenHash: string
}

/** Strict lowercase hostname check: no wildcards, schemes, ports, paths, or empty labels. */
export function normalizeSiteHost(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || /[\s*:/?#\\]/.test(trimmed)) return null
  const lower = trimmed.toLowerCase().replace(/\.$/, '')
  if (!lower || lower.length > 253 || lower.includes('..')) return null
  const labels = lower.split('.')
  if (!labels.every((label) => HOST_LABEL_RE.test(label))) return null
  return lower
}

/** Validates an http(s) URL and returns its exact lowercase hostname (no credentials allowed). */
export function parseRequestSiteHost(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > WP_BUILDER_MAX_URL_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  return normalizeSiteHost(parsed.hostname)
}

/** Resolves the single allowed SoftoSites app hostname; null fails closed (404). */
export function expectedAppHost(): string | null {
  const adminHost = process.env.ADMIN_HOST?.trim()
  if (adminHost) {
    if (adminHost.includes('://')) {
      try {
        return normalizeSiteHost(new URL(adminHost).hostname)
      } catch {
        return null
      }
    }
    const withoutPort = adminHost.replace(/:\d{1,5}$/, '')
    return normalizeSiteHost(withoutPort)
  }
  const appUrl = process.env.APP_URL?.trim()
  try {
    return normalizeSiteHost(new URL(appUrl || 'http://localhost:3000').hostname)
  } catch {
    return null
  }
}

function normalizeHeaderHost(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes(',') || /[\s/@?#\\]/.test(trimmed)) return null
  const withoutPort = trimmed.startsWith('[') ? null : trimmed.replace(/:\d{1,5}$/, '')
  return normalizeSiteHost(withoutPort)
}

/** Returns true only when the request targets the main SoftoSites app host (fails closed on mismatch or chains). */
export function isAppHostRequest(headers: Headers, requestUrl: string): boolean {
  const expected = expectedAppHost()
  if (!expected) return false
  const forwarded = headers.get('x-forwarded-host')
  const host = headers.get('host')
  let resolved: string | null = null
  if (forwarded !== null) {
    const f = normalizeHeaderHost(forwarded)
    if (!f) return false
    if (host !== null) {
      const h = normalizeHeaderHost(host)
      if (!h || h !== f) return false
    }
    resolved = f
  } else if (host !== null) {
    resolved = normalizeHeaderHost(host)
  } else {
    try {
      resolved = normalizeSiteHost(new URL(requestUrl).hostname)
    } catch {
      resolved = null
    }
  }
  return resolved === expected
}

/** Derives the 32-byte WP builder HMAC key using HKDF-SHA256 with the dedicated info string. */
export function deriveWpBuilderKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, WP_BUILDER_KEY_SALT, WP_BUILDER_KEY_INFO, 32))
}

function configuredRawSecrets(): string[] {
  const dedicated = process.env.SOFTOCHAIN_WP_BUILDER_SECRET?.trim()
  if (dedicated) return [dedicated]
  return sharedSecrets()
}

export function wpBuilderVerificationKeys(overrideSecrets?: readonly string[]): Buffer[] {
  const raw = overrideSecrets ? overrideSecrets.map((s) => s.trim()).filter(Boolean) : configuredRawSecrets()
  return [...new Set(raw)].map(deriveWpBuilderKey)
}

export function wpBuilderSecretsConfigured(overrideSecrets?: readonly string[]): boolean {
  return wpBuilderVerificationKeys(overrideSecrets).length > 0
}

function clampDailyCap(value: number): number {
  return Math.min(WP_BUILDER_MAX_DAILY_CAP, Math.max(WP_BUILDER_MIN_DAILY_CAP, value))
}

/** Mints a signed `scwp_<base64url(payload)>.<base64url(hmacSha256)>` token bound to one exact hostname. */
export function mintWpBuilderToken(payload: WpBuilderTokenPayload, secret?: string): string {
  const signingSecret = secret?.trim() || configuredRawSecrets()[0]
  if (!signingSecret) throw new WpBuilderError(503, 'Builder signing secret is not configured.')
  const site = normalizeSiteHost(payload.site)
  if (!site) throw new Error('Invalid site hostname for token.')
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= 0) throw new Error('Invalid expiration timestamp for token.')
  const out: WpBuilderTokenPayload = { site, exp: payload.exp }
  if (payload.dailyCap !== undefined) {
    if (!Number.isInteger(payload.dailyCap)) throw new Error('Invalid dailyCap for token.')
    out.dailyCap = clampDailyCap(payload.dailyCap)
  }
  if (payload.plan !== undefined) {
    if (typeof payload.plan !== 'string' || !payload.plan.trim() || payload.plan.length > WP_BUILDER_MAX_PLAN_CHARS) {
      throw new Error('Invalid plan name for token.')
    }
    out.plan = payload.plan.trim()
  }
  const body = base64url(JSON.stringify(out))
  const sig = createHmac('sha256', deriveWpBuilderKey(signingSecret)).update(body).digest('base64url')
  return `${WP_BUILDER_TOKEN_PREFIX}${body}.${sig}`
}

/** Verifies signature, format, exact lowercase hostname, and expiry. Never returns partial payload on failure. */
export function verifyWpBuilderToken(
  token: string,
  options: { secrets?: readonly string[]; nowMs?: number } = {},
): VerifiedWpBuilderToken | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > WP_BUILDER_MAX_TOKEN_CHARS) return null
  if (!token.startsWith(WP_BUILDER_TOKEN_PREFIX)) return null
  const parts = token.slice(WP_BUILDER_TOKEN_PREFIX.length).split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  if (!body || !sig || sig.length !== SHA256_B64URL_LEN || !BASE64URL_RE.test(body) || !BASE64URL_RE.test(sig)) {
    return null
  }
  const keys = wpBuilderVerificationKeys(options.secrets)
  if (keys.length === 0) return null
  let matched = false
  for (const key of keys) {
    const expected = createHmac('sha256', key).update(body).digest('base64url')
    if (safeEqualHex(expected, sig)) matched = true
  }
  if (!matched) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(fromBase64url(body).toString('utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.site !== 'string') return null
  const normalizedSite = normalizeSiteHost(record.site)
  if (!normalizedSite || record.site !== normalizedSite) return null
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000)
  if (typeof record.exp !== 'number' || !Number.isSafeInteger(record.exp) || record.exp <= nowSeconds) return null
  let dailyCap = WP_BUILDER_DEFAULT_DAILY_CAP
  if (record.dailyCap !== undefined) {
    if (typeof record.dailyCap !== 'number' || !Number.isInteger(record.dailyCap)) return null
    dailyCap = clampDailyCap(record.dailyCap)
  }
  let plan: string | undefined
  if (record.plan !== undefined) {
    if (typeof record.plan !== 'string' || !record.plan.trim() || record.plan.length > WP_BUILDER_MAX_PLAN_CHARS) {
      return null
    }
    plan = record.plan.trim()
  }
  return {
    site: normalizedSite,
    exp: record.exp,
    dailyCap,
    ...(plan !== undefined && { plan }),
    tokenHash: sha256Hex(token),
  }
}

export function extractBearerToken(authorization: string | null | undefined): string | null {
  if (!authorization) return null
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  return match ? match[1]! : null
}

// ── In-memory rate limits: per-token UTC day + per-IP sliding minute ────────────────────────────────────────────────
const tokenDailyBuckets = new Map<string, { day: string; count: number }>()
const ipMinuteBuckets = new Map<string, number[]>()

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

function secondsUntilNextUtcDay(nowMs: number): number {
  const d = new Date(nowMs)
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
  return Math.max(1, Math.ceil((nextMidnight - nowMs) / 1000))
}

export type RateResult = { ok: true; remaining: number } | { ok: false; retryAfterS: number }

export function takeWpIpMinuteSlot(headers: Headers, nowMs = Date.now()): RateResult {
  const ip = clientIp(headers)
  if (!ip) return { ok: true, remaining: WP_BUILDER_IP_PER_MINUTE }
  if (ipMinuteBuckets.size > MAX_RATE_BUCKETS) {
    for (const [key, list] of ipMinuteBuckets) {
      if (!list.length || nowMs - list[list.length - 1]! >= MINUTE_MS) ipMinuteBuckets.delete(key)
    }
  }
  const active = (ipMinuteBuckets.get(ip) ?? []).filter((t) => nowMs - t < MINUTE_MS)
  if (active.length >= WP_BUILDER_IP_PER_MINUTE) {
    ipMinuteBuckets.set(ip, active)
    return { ok: false, retryAfterS: Math.max(1, Math.ceil((active[0]! + MINUTE_MS - nowMs) / 1000)) }
  }
  active.push(nowMs)
  ipMinuteBuckets.set(ip, active)
  return { ok: true, remaining: WP_BUILDER_IP_PER_MINUTE - active.length }
}

export function takeWpTokenDailySlot(tokenHash: string, dailyCap: number, nowMs = Date.now()): RateResult {
  const day = utcDay(nowMs)
  const cap = clampDailyCap(dailyCap)
  if (tokenDailyBuckets.size > MAX_RATE_BUCKETS) {
    for (const [key, bucket] of tokenDailyBuckets) {
      if (bucket.day !== day) tokenDailyBuckets.delete(key)
    }
  }
  const existing = tokenDailyBuckets.get(tokenHash)
  const bucket = !existing || existing.day !== day ? { day, count: 0 } : existing
  if (bucket.count >= cap) {
    tokenDailyBuckets.set(tokenHash, bucket)
    return { ok: false, retryAfterS: secondsUntilNextUtcDay(nowMs) }
  }
  bucket.count++
  tokenDailyBuckets.set(tokenHash, bucket)
  return { ok: true, remaining: cap - bucket.count }
}

export function releaseWpTokenDailySlot(tokenHash: string, nowMs = Date.now()): void {
  const bucket = tokenDailyBuckets.get(tokenHash)
  if (bucket && bucket.day === utcDay(nowMs) && bucket.count > 0) bucket.count--
}

export function resetWpBuilderLimits(): void {
  tokenDailyBuckets.clear()
  ipMinuteBuckets.clear()
}

// ── Safe body reading and validation ────────────────────────────────────────────────────────────────────────────────
export interface WpPlanRequestInput {
  system: string
  prompt: string
  site: string
}

export async function readJsonBodyWithLimit(request: Request, maxBytes = WP_BUILDER_MAX_BODY_BYTES): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!/^\s*application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new WpBuilderError(400, 'Content-Type must be application/json.')
  }
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null && /^\d+$/.test(contentLength.trim()) && Number(contentLength.trim()) > maxBytes) {
    throw new WpBuilderError(413, 'Request body is too large.')
  }
  if (!request.body) throw new WpBuilderError(400, 'Request body must be valid JSON.')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new WpBuilderError(413, 'Request body is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new WpBuilderError(400, 'Request body must be valid UTF-8 JSON.')
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new WpBuilderError(400, 'Request body must be valid JSON.')
  }
}

export function validateWpPlanRequest(body: unknown, tokenSite: string): WpPlanRequestInput {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WpBuilderError(400, 'Request body must be a JSON object.')
  }
  const record = body as Record<string, unknown>
  const system = record.system
  if (typeof system !== 'string' || system.trim().length === 0 || system.length > WP_BUILDER_MAX_SYSTEM_CHARS) {
    throw new WpBuilderError(400, `system must be a string between 1 and ${WP_BUILDER_MAX_SYSTEM_CHARS} characters.`)
  }
  const prompt = record.prompt
  if (typeof prompt !== 'string' || prompt.trim().length === 0 || prompt.length > WP_BUILDER_MAX_PROMPT_CHARS) {
    throw new WpBuilderError(400, `prompt must be a string between 1 and ${WP_BUILDER_MAX_PROMPT_CHARS} characters.`)
  }
  const siteHost = parseRequestSiteHost(record.site)
  if (!siteHost) {
    throw new WpBuilderError(400, 'site must be a valid http or https URL.')
  }
  if (siteHost !== tokenSite) {
    throw new WpBuilderError(400, 'site URL host does not match token.')
  }
  return { system, prompt, site: siteHost }
}

// ── JSON extraction from model text ─────────────────────────────────────────────────────────────────────────────────
function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export function extractPlanObject(rawText: string): Record<string, unknown> | null {
  if (typeof rawText !== 'string') return null
  const trimmed = rawText.trim()
  if (!trimmed) return null
  const direct = tryParseJsonObject(trimmed)
  if (direct) return direct
  const outerFence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (outerFence) {
    const parsed = tryParseJsonObject(outerFence[1]!.trim())
    if (parsed) return parsed
  }
  const embeddedFence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed)
  if (embeddedFence) {
    const parsed = tryParseJsonObject(embeddedFence[1]!.trim())
    if (parsed) return parsed
  }
  return null
}

// ── Upstream AI invocation reusing @shopnex/ai PlatformAi & KeyPool ─────────────────────────────────────────────────
let overrideAi: PlatformAi | null = null
let cachedAi: { base: ReturnType<typeof platformAi>['config']; gemini: string; groq: string; ai: PlatformAi } | null = null

/** Tests: inject a PlatformAi instance (with custom fetch) for the WP builder endpoint. */
export function setWpBuilderAi(next: PlatformAi | null): void {
  overrideAi = next
  if (next === null) cachedAi = null
}

export function resolveWpBuilderAi(): PlatformAi {
  if (overrideAi) return overrideAi
  const base = platformAi().config
  const gemini = process.env.SOFTOCHAIN_WP_BUILDER_GEMINI_MODEL?.trim() || WP_BUILDER_GEMINI_MODEL
  const groq = process.env.SOFTOCHAIN_WP_BUILDER_GROQ_MODEL?.trim() || WP_BUILDER_GROQ_MODEL
  if (!cachedAi || cachedAi.base !== base || cachedAi.gemini !== gemini || cachedAi.groq !== groq) {
    cachedAi = {
      base,
      gemini,
      groq,
      ai: new PlatformAi({
        ...base,
        models: { gemini, groq },
      }),
    }
  }
  return cachedAi.ai
}

export function isWpBuilderAiConfigured(): boolean {
  return resolveWpBuilderAi().configured
}

export async function generateWpBuilderPlan(input: WpPlanRequestInput): Promise<Record<string, unknown>> {
  const ai = resolveWpBuilderAi()
  if (!ai.configured) {
    throw new WpBuilderError(503, 'AI service is not configured.')
  }
  let result: Awaited<ReturnType<PlatformAi['complete']>>
  try {
    result = await ai.complete({
      system: input.system,
      text: input.prompt,
      maxTokens: WP_BUILDER_MAX_TOKENS,
      json: true,
    })
  } catch (error) {
    if (error instanceof PlatformAiError) {
      log.warn({ site: input.site, code: error.code, attempts: error.attempts }, 'wp builder ai call failed')
      if (error.code === 'DISABLED' || error.code === 'NOT_CONFIGURED') {
        throw new WpBuilderError(503, 'AI service is not configured.')
      }
      if (error.code === 'BUDGET_EXHAUSTED') {
        throw new WpBuilderError(429, 'Daily AI limit reached. Try again tomorrow.')
      }
      if (error.code === 'REJECTED') {
        throw new WpBuilderError(502, 'AI service could not process this request.')
      }
      throw new WpBuilderError(503, 'AI service is temporarily unavailable. Try again shortly.')
    }
    log.warn({ site: input.site, errorName: error instanceof Error ? error.name : 'unknown' }, 'wp builder ai error')
    throw new WpBuilderError(502, 'AI service failed to generate a plan.')
  }
  const plan = extractPlanObject(result.text)
  if (!plan) {
    log.warn({ site: input.site, provider: result.provider, keyLabel: result.keyLabel, reason: 'invalid_json' }, 'wp builder invalid ai output')
    throw new WpBuilderError(502, 'AI service returned an invalid plan.')
  }
  log.info(
    {
      site: input.site,
      provider: result.provider,
      keyLabel: result.keyLabel,
      inputTokens: result.inputTokens ?? 0,
      outputTokens: result.outputTokens ?? 0,
    },
    'wp builder plan generated',
  )
  return plan
}
