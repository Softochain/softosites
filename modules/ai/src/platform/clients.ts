// The two platform providers, called over plain HTTPS (no SDK): Gemini's generateContent and Groq's OpenAI-compatible
// chat completions. Both are asked for JSON; the caller checks it against the capability's schema. A failure comes back
// as a ProviderError the pool can act on. Error text from a provider is cut short and never contains our key (the key
// goes in a header, not the URL).
import type { FailureKind, PlatformProvider } from './pool'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface ChatRequest {
  system: string
  text: string
  maxTokens: number
  /** Ask for a JSON object */
  json: boolean
}

export interface ChatResult {
  text: string
  model: string
  inputTokens?: number
  outputTokens?: number
  finishReason?: string
}

const GROQ_MAX_TOKENS = 8192

/** Keeps JSON edits fast and stops reasoning tokens from eating maxOutputTokens on Gemini models */
function geminiThinkingConfig(model: string, json: boolean): Record<string, unknown> | undefined {
  if (!json) return undefined
  if (/^gemini-3(?:-|$)/i.test(model)) return { thinkingLevel: 'minimal' }
  if (/^gemini-2\.5(?:-|$)/i.test(model)) return { thinkingBudget: 0 }
  return undefined
}

export class ProviderError extends Error {
  constructor(
    readonly provider: PlatformProvider,
    readonly status: number,
    /** null: not worth trying another key (a bad request fails the same everywhere) */
    readonly kind: FailureKind | null,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message)
  }
}

const TIMEOUT_MS = 55_000

const retryAfter = (res: Response) => {
  const value = res.headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds * 1000
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

/** Sorts an HTTP failure into what the pool does with the key */
export function classify(status: number, body: string): FailureKind | null {
  if (status === 429) {
    // Gemini: RESOURCE_EXHAUSTED with a per-day quota; Groq: "tokens per day" / "requests per day"
    return /per.?day|daily|quota|insufficient|billing|exceeded your current/i.test(body) ? 'quota_exhausted' : 'rate_limited'
  }
  if (status === 401 || status === 403) return 'auth'
  // Gemini answers a bad, expired or blocked key with 400 (API_KEY_INVALID / PERMISSION_DENIED), not 401/403:
  // that is the key, not the request, so set the key aside and try the next one
  if (status === 400 && /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED/i.test(body)) return 'auth'
  if (status === 408) return 'timeout'
  if (status >= 500) return 'server_error'
  return null
}

async function send(provider: PlatformProvider, fetchFn: FetchLike, url: string, init: RequestInit) {
  let res: Response
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw new ProviderError(provider, 0, timedOut ? 'timeout' : 'server_error', timedOut ? 'timed out' : 'network error')
  }
  const body = await res.text()
  if (!res.ok) {
    throw new ProviderError(provider, res.status, classify(res.status, body), `${provider} ${String(res.status)}: ${body.slice(0, 200)}`, retryAfter(res))
  }
  try {
    return JSON.parse(body) as Record<string, unknown>
  } catch {
    throw new ProviderError(provider, res.status, 'server_error', `${provider} answered something other than JSON`)
  }
}

export async function gemini(fetchFn: FetchLike, key: string, model: string, req: ChatRequest): Promise<ChatResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
  const thinking = geminiThinkingConfig(model, req.json)
  const sendGemini = (withThinking: boolean) =>
    send('gemini', fetchFn, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.text }] }],
        generationConfig: {
          maxOutputTokens: req.maxTokens,
          ...(req.json && { responseMimeType: 'application/json' }),
          ...(withThinking && thinking && { thinkingConfig: thinking }),
        },
      }),
    })
  let raw: Record<string, unknown>
  try {
    raw = await sendGemini(true)
  } catch (error) {
    if (thinking && error instanceof ProviderError && error.status === 400 && /thinking/i.test(error.message)) {
      raw = await sendGemini(false)
    } else {
      throw error
    }
  }
  const data = raw as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
    modelVersion?: string
  }
  const candidate = data.candidates?.[0]
  const text = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  if (!text) throw new ProviderError('gemini', 200, null, `gemini returned no text (${candidate?.finishReason ?? 'no candidate'})`)
  return {
    text,
    model: data.modelVersion ?? model,
    inputTokens: data.usageMetadata?.promptTokenCount,
    outputTokens: data.usageMetadata?.candidatesTokenCount,
    finishReason: candidate?.finishReason,
  }
}

export async function groq(fetchFn: FetchLike, key: string, model: string, req: ChatRequest): Promise<ChatResult> {
  const data = (await send('groq', fetchFn, 'https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_tokens: Math.min(req.maxTokens, GROQ_MAX_TOKENS),
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.text },
      ],
      ...(req.json && { response_format: { type: 'json_object' } }),
    }),
  })) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number }
    model?: string
  }
  const choice = data.choices?.[0]
  const text = choice?.message?.content ?? ''
  if (!text) throw new ProviderError('groq', 200, null, 'groq returned no text')
  return {
    text,
    model: data.model ?? model,
    inputTokens: data.usage?.prompt_tokens,
    outputTokens: data.usage?.completion_tokens,
    finishReason: choice?.finish_reason,
  }
}

export const CLIENTS: Record<PlatformProvider, typeof gemini> = { gemini, groq }
