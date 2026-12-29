// Hono router for POST /api/builder/plan (mounted under /builder by routes.ts, app host only).
import { Hono, type Context } from 'hono'
import {
  WpBuilderError,
  extractBearerToken,
  generateWpBuilderPlan,
  isAppHostRequest,
  isWpBuilderAiConfigured,
  readJsonBodyWithLimit,
  releaseWpTokenDailySlot,
  takeWpIpMinuteSlot,
  takeWpTokenDailySlot,
  validateWpPlanRequest,
  verifyWpBuilderToken,
  wpBuilderSecretsConfigured,
} from './wp-builder'

const router = new Hono()

function jsonError(c: Context, status: 400 | 401 | 404 | 413 | 429 | 502 | 503, message: string, retryAfterS?: number) {
  if (retryAfterS !== undefined) c.header('retry-after', String(retryAfterS))
  return c.json({ error: message }, status, { 'cache-control': 'no-store' })
}

// App-host guard: return 404 on shop subdomains, previews, and customer custom domains for every /api/builder/* path.
router.use('*', async (c, next) => {
  if (!isAppHostRequest(c.req.raw.headers, c.req.url)) return jsonError(c, 404, 'Not found')
  await next()
})

router.post('/plan', async (c) => {
  if (!wpBuilderSecretsConfigured()) {
    return jsonError(c, 503, 'Builder service is not configured.')
  }

  const ipSlot = takeWpIpMinuteSlot(c.req.raw.headers)
  if (!ipSlot.ok) {
    return jsonError(c, 429, 'Too many requests. Try again shortly.', ipSlot.retryAfterS)
  }

  const bearer = extractBearerToken(c.req.header('authorization'))
  const verified = bearer ? verifyWpBuilderToken(bearer) : null
  if (!verified) {
    return jsonError(c, 401, 'Invalid or expired builder token.')
  }

  let rawBody: unknown
  let input: ReturnType<typeof validateWpPlanRequest>
  try {
    rawBody = await readJsonBodyWithLimit(c.req.raw)
    input = validateWpPlanRequest(rawBody, verified.site)
  } catch (error) {
    if (error instanceof WpBuilderError) return jsonError(c, error.status, error.message, error.retryAfterS)
    return jsonError(c, 400, 'Invalid request body.')
  }

  if (!isWpBuilderAiConfigured()) {
    return jsonError(c, 503, 'AI service is not configured.')
  }

  const nowMs = Date.now()
  const dailySlot = takeWpTokenDailySlot(verified.tokenHash, verified.dailyCap, nowMs)
  if (!dailySlot.ok) {
    return jsonError(c, 429, 'Daily plan limit reached. Try again tomorrow.', dailySlot.retryAfterS)
  }

  try {
    const plan = await generateWpBuilderPlan(input)
    return c.json({ plan }, 200, { 'cache-control': 'no-store' })
  } catch (error) {
    if (error instanceof WpBuilderError) {
      if (error.status === 503) releaseWpTokenDailySlot(verified.tokenHash, nowMs)
      return jsonError(c, error.status, error.message, error.retryAfterS)
    }
    return jsonError(c, 502, 'AI service failed to generate a plan.')
  }
})

router.all('*', (c) => jsonError(c, 404, 'Not found'))

export const wpBuilderRoutes = router
