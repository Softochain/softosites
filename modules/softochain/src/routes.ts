// The HTTP surface of the SoftoChain layer, mounted under /api by modules/api:
//   /api/softochain/*       provisioning API for FOSSBilling (A5), HMAC-signed, idempotent
//   /api/sso/fossbilling    one-time signed login link (A4)
//   /api/tls/allowed        Caddy on-demand TLS "ask" (A6)
//   /api/healthz            liveness + database check for the host healthcheck (H9)
// Contract: docs/softochain/contracts/provisioning-api.md
import { randomBytes } from 'node:crypto'
import { and, eq, lt, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { db } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { isDomainError } from '@shopnex/kit'
import { NONCE_TTL_SECONDS, IDEMPOTENCY_LEASE_SECONDS, IDEMPOTENCY_TTL_SECONDS, TIMESTAMP_WINDOW_SECONDS, sharedSecrets, tlsAskToken } from './config'
import { KEY_VERSION, verificationKeys } from './keys'
import { attachDomain, detachDomain, domainStatus } from './domains'
import { FieldError, SoftochainError, WIRE_CODE, type SoftochainErrorCode } from './errors'
import { setPlatformFeature } from './features'
import { registerHooks } from './gate'
import * as lifecycle from './lifecycle'
import { safeEqualHex, sha256Hex, sign } from './signing'
import { retrySiteBuild } from './site-build'
import { SsoError, ssoLogin } from './sso'
import { softochainIdempotency, softochainNonces } from './softochain.schema'
import { startSweeper } from './sweeper'
import { isHostAllowed, listShopHosts, listSyncDomains } from './tls'
import { wpBuilderRoutes } from './wp-builder.router'

const log = createLogger('softochain')
export const API_VERSION = '1.0.0'
const MAX_BODY = 100_000

registerHooks()
startSweeper()

type ErrorBody = { error: { code: string; message?: string; fields?: Record<string, string> } }
const failure = (c: Context, status: number, code: string, message?: string, fields?: Record<string, string>) =>
  c.json({ error: { code, ...(message && { message }), ...(fields && Object.keys(fields).length && { fields }) } } satisfies ErrorBody, status as 400)
/** 503 + Retry-After: the caller should retry the same request with the same key */
const retryLater = (c: Context, message: string) => {
  c.header('retry-after', '5')
  return failure(c, 503, 'unavailable', message)
}

const STATUS_OF: Record<SoftochainErrorCode, number> = { VALIDATION_FAILED: 400, NOT_FOUND: 404, CONFLICT: 409, LIMIT_REACHED: 422 }

// ── signing: signature first (so strangers cannot fill the nonce table), then the nonce, then the body ─────────────
async function verifySignature(c: Context, body: string): Promise<Response | null> {
  if (!sharedSecrets().length) return failure(c, 503, 'unavailable', 'The provisioning API is not configured')
  const timestamp = c.req.header('x-sc-timestamp') ?? ''
  const nonce = c.req.header('x-sc-nonce') ?? ''
  const signature = c.req.header('x-sc-signature') ?? ''
  if (!/^\d{9,12}$/.test(timestamp) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(signature)) {
    return failure(c, 401, 'bad_signature')
  }
  // L2: a module that says key version 2 signs with the derived API key; one that says nothing is an older module that
  // signs with the raw secret (accepted only while legacy signatures are on). Current and next secret both count.
  const version = c.req.header('x-sc-key-version')
  if (version !== undefined && version !== KEY_VERSION) return failure(c, 401, 'bad_signature')
  const url = new URL(c.req.url)
  const keys = verificationKeys('api', { derivedOnly: version === KEY_VERSION }).filter((k) => k.legacy === (version === undefined))
  const canonical = { timestamp, nonce, method: c.req.method, path: url.pathname + url.search, body }
  let matched = false
  for (const { key } of keys) if (safeEqualHex(sign(key, canonical), signature)) matched = true
  if (!matched) return failure(c, 401, 'bad_signature')
  if (version === undefined) log.warn('softochain api: request signed with the raw shared secret (update the FOSSBilling module, then set SOFTOCHAIN_LEGACY_SIGNATURES=off)')
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TIMESTAMP_WINDOW_SECONDS) return failure(c, 401, 'stale_timestamp')
  const now = new Date()
  await db.delete(softochainNonces).where(lt(softochainNonces.expiresAt, now))
  const fresh = await db
    .insert(softochainNonces)
    .values({ nonce, expiresAt: new Date(now.getTime() + NONCE_TTL_SECONDS * 1000) })
    .onConflictDoNothing()
    .returning({ nonce: softochainNonces.nonce })
  if (fresh.length === 0) return failure(c, 401, 'replayed_nonce')
  return null
}

type Handled = { status: number; body: unknown }

function toHandled(error: unknown): Handled | null {
  if (error instanceof SoftochainError) {
    const code = (error as unknown as { code: SoftochainErrorCode }).code
    const fields = error instanceof FieldError ? error.fields : undefined
    return { status: STATUS_OF[code], body: { error: { code: WIRE_CODE[code], message: error.message, ...(fields && Object.keys(fields).length ? { fields } : {}) } } }
  }
  if (isDomainError(error)) return { status: 400, body: { error: { code: 'validation_failed', message: error.message } } }
  return null
}

/** Runs the handler; domain errors become the contract's error body, anything else is a 500 `unavailable` */
async function guarded(fn: () => Promise<Handled>): Promise<Handled> {
  try {
    return await fn()
  } catch (error) {
    const known = toHandled(error)
    if (known) return known
    log.error({ err: error }, 'softochain route failed')
    return { status: 500, body: { error: { code: 'unavailable', message: 'Something went wrong, try again' } } }
  }
}

const api = new Hono()

// Reads and writes of the provisioning API: signature, replay, JSON body, Idempotency-Key for writes
api.use('/softochain/*', async (c, next) => {
  const raw = await c.req.text()
  if (raw.length > MAX_BODY) return failure(c, 413 as 400, 'validation_failed', 'Body too large')
  const denied = await verifySignature(c, raw)
  if (denied) return denied
  let body: unknown = {}
  if (raw.trim()) {
    try {
      body = JSON.parse(raw)
    } catch {
      return failure(c, 400, 'validation_failed', 'Body is not valid JSON')
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return failure(c, 400, 'validation_failed', 'Body must be a JSON object')
  }
  c.set('body' as never, body as never)

  const method = c.req.method
  if (method !== 'POST' && method !== 'DELETE') return next()
  const key = c.req.header('idempotency-key') ?? ''
  if (key.length < 8 || key.length > 200) return failure(c, 400, 'validation_failed', 'Idempotency-Key header is required (8 to 200 characters)')
  const url = new URL(c.req.url)
  const requestHash = sha256Hex(`${method}\n${url.pathname + url.search}\n${raw}`)
  const now = new Date()
  await db.delete(softochainIdempotency).where(lt(softochainIdempotency.createdAt, new Date(now.getTime() - IDEMPOTENCY_TTL_SECONDS * 1000)))
  // Claim the key before running: a concurrent repeat sees the claim instead of running the handler twice
  // A claim left at status 0 longer than the lease belongs to a request that died mid-flight (H3): release it so the
  // caller's retry can run instead of getting a permanent conflict for 24 hours
  await db
    .delete(softochainIdempotency)
    .where(and(eq(softochainIdempotency.key, key), eq(softochainIdempotency.status, 0), lt(softochainIdempotency.createdAt, new Date(now.getTime() - IDEMPOTENCY_LEASE_SECONDS * 1000))))
  const claimed = await db.insert(softochainIdempotency).values({ key, requestHash, status: 0, body: '' }).onConflictDoNothing().returning({ key: softochainIdempotency.key })
  if (claimed.length === 0) {
    const [seen] = await db.select().from(softochainIdempotency).where(eq(softochainIdempotency.key, key))
    if (!seen) return retryLater(c, 'Try again')
    if (seen.requestHash !== requestHash) return failure(c, 409, 'conflict', 'Idempotency-Key was used for a different request')
    // Still running: retryable (503 + Retry-After), never a final 409
    if (seen.status === 0) return retryLater(c, 'The first request with this key is still running')
    return c.body(seen.body, seen.status as 200, { 'content-type': 'application/json', 'idempotent-replay': 'true' })
  }
  await next()
  const res = c.res
  if (res.status >= 500) {
    await db.delete(softochainIdempotency).where(and(eq(softochainIdempotency.key, key), eq(softochainIdempotency.status, 0)))
    return
  }
  const text = await res.clone().text()
  await db.update(softochainIdempotency).set({ status: res.status, body: text }).where(eq(softochainIdempotency.key, key))
})

const bodyOf = (c: Context) => c.get('body' as never) as Record<string, unknown>
const respond = async (c: Context, ok: number, fn: () => Promise<unknown>) => {
  const out = await guarded(async () => ({ status: ok, body: await fn() }))
  return c.json(out.body as object, out.status as 200)
}

api.get('/softochain/health', (c) => c.json({ ok: true, version: API_VERSION }))

api.post('/softochain/shops', (c) => respond(c, 201, () => lifecycle.createPreview(bodyOf(c) as unknown as lifecycle.CreatePreviewInput)))
api.get('/softochain/shops/:id', (c) => respond(c, 200, () => lifecycle.getView(db, c.req.param('id'))))
// Reconcile a create whose answer was lost (M3): the shop made for this FOSSBilling project number, or 404
api.get('/softochain/shops/by-project/:no', (c) =>
  respond(c, 200, () => {
    const raw = c.req.param('no')
    return lifecycle.getViewByProjectNo(db, /^\d{1,10}$/.test(raw) ? Number(raw) : -1)
  }),
)
api.post('/softochain/shops/:id/claim', (c) => respond(c, 200, () => lifecycle.claim(c.req.param('id'), bodyOf(c).owner as never)))
api.post('/softochain/shops/:id/activate', (c) => respond(c, 200, () => lifecycle.activate(c.req.param('id'), bodyOf(c) as unknown as lifecycle.ActivateInput)))
api.post('/softochain/shops/:id/suspend', (c) => respond(c, 200, () => lifecycle.suspend(c.req.param('id'))))
api.post('/softochain/shops/:id/unsuspend', (c) => respond(c, 200, () => lifecycle.unsuspend(c.req.param('id'))))
api.post('/softochain/shops/:id/terminate', (c) => respond(c, 200, () => lifecycle.terminate(c.req.param('id'))))
api.post('/softochain/shops/:id/restore', (c) => respond(c, 200, () => lifecycle.restore(c.req.param('id'))))
api.post('/softochain/shops/:id/plan', (c) => respond(c, 200, () => lifecycle.changePlan(c.req.param('id'), String(bodyOf(c).plan ?? ''))))
// A4: runs a failed AI site build again (anything else is left alone) and answers with the shop view and its build status
api.post('/softochain/shops/:id/build', (c) =>
  respond(c, 200, async () => {
    const id = c.req.param('id')
    await lifecycle.getView(db, id) // NOT_FOUND for another id
    await retrySiteBuild(id)
    return lifecycle.getView(db, id)
  }),
)
api.post('/softochain/shops/:id/extend-preview', (c) => respond(c, 200, () => lifecycle.extendPreview(c.req.param('id'), bodyOf(c).hours as number)))
// Platform override of a feature (ecommerce on or off for this shop, null = back to the owner); data is never touched
api.post('/softochain/shops/:id/features', (c) =>
  respond(c, 200, async () => {
    const body = bodyOf(c)
    await setPlatformFeature(db, c.req.param('id'), body.feature, body.enabled)
    return lifecycle.getView(db, c.req.param('id'))
  }),
)
api.delete('/softochain/shops/:id', (c) => respond(c, 200, () => lifecycle.deletePreview(c.req.param('id'))))

// Domains: the shop must exist and be ours (a 404 for any other id)
api.post('/softochain/shops/:id/domains', (c) =>
  respond(c, 201, async () => {
    await lifecycle.load(db, c.req.param('id'))
    return attachDomain(c.req.param('id'), String(bodyOf(c).domain ?? ''))
  }),
)
api.get('/softochain/shops/:id/domains/:domain', (c) =>
  respond(c, 200, async () => {
    await lifecycle.load(db, c.req.param('id'))
    return domainStatus(c.req.param('id'), c.req.param('domain'))
  }),
)
api.delete('/softochain/shops/:id/domains/:domain', (c) =>
  respond(c, 200, async () => {
    await lifecycle.load(db, c.req.param('id'))
    return detachDomain(c.req.param('id'), c.req.param('domain'))
  }),
)

api.get('/softochain/shops/:id/usage', (c) =>
  respond(c, 200, () => {
    const days = Number(c.req.query('days') ?? 7)
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new FieldError('VALIDATION_FAILED', 'days must be 1 to 90', { days: 'invalid' })
    return lifecycle.usage(c.req.param('id'), days)
  }),
)

api.route('/builder', wpBuilderRoutes)
api.notFound((c) => failure(c, 404, 'not_found'))

// ── SSO (A4) ─────────────────────────────────────────────────────────────────────────────────────────────────────
const closedPage = () =>
  new Response(
    '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Link expired</title></head>' +
      '<body style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#1f2937;text-align:center"><main style="padding:1.5rem">' +
      '<h1 style="font-size:1.4rem;margin:0 0 .5rem">এই লিংকটির মেয়াদ শেষ / This link has expired</h1>' +
      '<p style="margin:0;color:#6b7280">আপনার SoftoChain ড্যাশবোর্ড থেকে আবার "Open builder" চাপুন।<br>Open the builder again from your SoftoChain dashboard.</p></main></body></html>',
    { status: 401, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )

api.get('/sso/fossbilling', async (c) => {
  const keys = verificationKeys('sso')
  const token = c.req.query('token')
  if (!keys.length || !token) return closedPage()
  try {
    const { location, cookie } = await ssoLogin(keys, token, c.req.query('next') ?? null)
    return new Response(null, { status: 302, headers: { location, 'set-cookie': cookie, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
  } catch (error) {
    if (!(error instanceof SsoError)) log.error({ err: error }, 'softochain sso failed')
    else log.warn({ reason: error.reason }, 'softochain sso refused')
    return closedPage()
  }
})

// ── health (H9) ──────────────────────────────────────────────────────────────────────────────────────────────────
// Unauthenticated and free of data: 200 {ok:true} when the database answers a trivial query, 503 {ok:false} otherwise
// (the reason goes to the log, never to the caller). Used by deploy/ops/softosites-healthcheck.sh and uptime monitors.
api.get('/healthz', async (c) => {
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('database check timed out')), 3000).unref()),
    ])
    return c.json({ ok: true }, 200, { 'cache-control': 'no-store' })
  } catch (error) {
    log.error({ err: error }, 'healthz: database check failed')
    return c.json({ ok: false }, 503, { 'cache-control': 'no-store' })
  }
})

// ── TLS ask (A6) ─────────────────────────────────────────────────────────────────────────────────────────────────
api.get('/tls/allowed', async (c) => {
  const need = tlsAskToken()
  if (need && !safeEqualHex(c.req.query('token') ?? '', need)) return c.text('unauthorized', 401)
  const allowed = await isHostAllowed(db, c.req.query('domain'))
  return allowed ? c.text('ok', 200) : c.text('not allowed', 404)
})

// The host's nginx sync script reads this (cron/systemd timer, every minute). Token required: no TLS_ASK_TOKEN, no list.
api.get('/tls/domains', async (c) => {
  const need = tlsAskToken()
  if (!need) return c.text('not configured', 503)
  if (!safeEqualHex(c.req.query('token') ?? c.req.header('x-sync-token') ?? '', need)) return c.text('unauthorized', 401)
  return c.json({ domains: await listSyncDomains(db) }, 200, { 'cache-control': 'no-store' })
})

// The host's shop-certificate sync reads this (deploy/nginx/softosites-sync-shop-certs.sh). Same token as /tls/domains.
api.get('/tls/shop-hosts', async (c) => {
  const need = tlsAskToken()
  if (!need) return c.text('not configured', 503)
  if (!safeEqualHex(c.req.query('token') ?? c.req.header('x-sync-token') ?? '', need)) return c.text('unauthorized', 401)
  return c.json({ hosts: await listShopHosts(db) }, 200, { 'cache-control': 'no-store' })
})

export const softochainRoutes = api
export const newNonce = () => randomBytes(16).toString('hex')
