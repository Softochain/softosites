// The chat builder's client state, kept apart from React so it can be tested on its own: the server streams
// BuilderEvent objects (modules/softochain/src/builder.ts) and `reduce` folds each into what the screen shows.

export const STEPS = ['read', 'design', 'apply', 'preview'] as const
export type Step = (typeof STEPS)[number]
export type StepState = 'pending' | 'active' | 'done'

export type Credits = {
  builds: { used: number; limit: number | null }
  edits: { used: number; limit: number | null }
}
export type Turn = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: 'ok' | 'failed'
  kind: 'build' | 'edit' | null
  attachments: string[]
  createdAt: string
  canRestore: boolean
}
export type BuilderEvent =
  | { type: 'turn'; turn: Turn }
  | { type: 'step'; step: Step; state: 'active' | 'done' }
  | { type: 'delta'; text: string }
  | { type: 'done'; turn: Turn; credits: Credits; themeCopyId: string | null }
  | { type: 'error'; code: 'limit' | 'ai' | 'unavailable'; message: string; credits: Credits }

/** A message on screen: a stored turn, or the answer being written right now */
export type Message = Turn & { streaming?: boolean; steps?: Record<Step, StepState> }

export type ChatState = {
  messages: Message[]
  busy: boolean
  credits: Credits
  themeCopyId: string | null
  unpublished: boolean
  /** Bumped whenever the draft changed: the preview reloads */
  reloadKey: number
  /** The site has been built at least once (the next message is an edit) */
  built: boolean
}

export const PENDING_ID = 'pending-answer'
const noSteps = (): Record<Step, StepState> => ({ read: 'pending', design: 'pending', apply: 'pending', preview: 'pending' })

export function initialState(input: {
  turns: Turn[]
  credits: Credits
  themeCopyId: string | null
  unpublished: boolean
  build?: { status: string } | null
}): ChatState {
  return {
    messages: input.turns,
    busy: false,
    credits: input.credits,
    themeCopyId: input.themeCopyId,
    unpublished: input.unpublished,
    reloadKey: 0,
    built:
      input.turns.some((t) => t.role === 'assistant' && t.status === 'ok' && t.kind !== null) ||
      (!!input.themeCopyId && (input.build?.status === 'succeeded' || input.build?.status === 'fallback')),
  }
}

/** The customer pressed Send: show their message right away and an empty answer with its steps */
export function send(state: ChatState, text: string, attachments: string[] = [], now = new Date()): ChatState {
  const mine: Message = {
    id: `local-${now.getTime()}`,
    role: 'user',
    text,
    status: 'ok',
    kind: null,
    attachments,
    createdAt: now.toISOString(),
    canRestore: false,
  }
  const answer: Message = { ...mine, id: PENDING_ID, role: 'assistant', text: '', attachments: [], streaming: true, steps: noSteps() }
  return { ...state, busy: true, messages: [...state.messages, mine, answer] }
}

const updatePending = (state: ChatState, fn: (m: Message) => Message): ChatState => ({
  ...state,
  messages: state.messages.map((m) => (m.id === PENDING_ID ? fn(m) : m)),
})

export function reduce(state: ChatState, event: BuilderEvent): ChatState {
  switch (event.type) {
    case 'turn': {
      // The server's copy of the customer's message replaces the local one (same text, real id)
      let i = -1
      state.messages.forEach((m, at) => {
        if (m.role === 'user' && m.id.startsWith('local-')) i = at
      })
      if (i < 0) return state
      const messages = state.messages.slice()
      messages[i] = event.turn
      return { ...state, messages }
    }
    case 'step':
      return updatePending(state, (m) => ({ ...m, steps: { ...(m.steps ?? noSteps()), [event.step]: event.state } }))
    case 'delta':
      return updatePending(state, (m) => ({ ...m, text: m.text + event.text }))
    case 'done':
      return {
        ...updatePending(state, () => ({ ...event.turn, steps: allDone() })),
        busy: false,
        credits: event.credits,
        themeCopyId: event.themeCopyId ?? state.themeCopyId,
        // A build is published at once; an edit waits for Publish
        unpublished: event.turn.kind === 'edit' ? true : state.unpublished,
        reloadKey: state.reloadKey + 1,
        built: true,
      }
    case 'error':
      return {
        ...updatePending(state, (m) => ({ ...m, id: `failed-${m.createdAt}`, text: event.message, status: 'failed', streaming: false })),
        busy: false,
        credits: event.credits,
      }
  }
}

const allDone = (): Record<Step, StepState> => ({ read: 'done', design: 'done', apply: 'done', preview: 'done' })

/** The stream broke (network): end the answer with a plain message, nothing else changed on our side */
export function interrupted(state: ChatState, message: string): ChatState {
  if (!state.busy) return state
  return {
    ...updatePending(state, (m) => ({ ...m, id: `failed-${m.createdAt}`, text: message, status: 'failed', streaming: false })),
    busy: false,
  }
}

/** A restore or undo answered with its own step: add it, the preview reloads, the draft now differs */
export function restored(state: ChatState, turn: Turn): ChatState {
  return { ...state, messages: [...state.messages, turn], reloadKey: state.reloadKey + 1, unpublished: true }
}

export function published(state: ChatState): ChatState {
  return { ...state, unpublished: false, reloadKey: state.reloadKey + 1 }
}

/** What's left today for the next message: builds before the first build, edits after */
export function remaining(credits: Credits, built: boolean): { left: number | null; limit: number | null; kind: 'build' | 'edit' } {
  const c = built ? credits.edits : credits.builds
  return { left: c.limit === null ? null : Math.max(0, c.limit - c.used), limit: c.limit, kind: built ? 'edit' : 'build' }
}

/** The versions the customer can go back to, newest first */
export function versions(messages: Message[]): Message[] {
  return messages.filter((m) => m.role === 'assistant' && m.canRestore).reverse()
}

export const STEP_LABEL: Record<'bn' | 'en', Record<Step, string>> = {
  en: { read: 'Reading your message', design: 'Designing with AI', apply: 'Applying to your site', preview: 'Updating the preview' },
  bn: { read: 'আপনার মেসেজ পড়ছি', design: 'AI দিয়ে ডিজাইন করছি', apply: 'সাইটে বসাচ্ছি', preview: 'প্রিভিউ আপডেট করছি' },
}

/** Starter prompts for an empty chat, in Bangla and English */
export const STARTERS: { label: string; prompt: string }[] = [
  { label: 'শাড়ির অনলাইন শপ', prompt: 'আমি হাতে বোনা জামদানি ও টাঙ্গাইল শাড়ি বিক্রি করি। সারা দেশে ক্যাশ অন ডেলিভারি দিই। একটা সুন্দর অনলাইন শপ বানাও।' },
  { label: 'Restaurant in Dhaka', prompt: 'A family restaurant in Dhanmondi, Dhaka serving Bangladeshi and Chinese food. Show the menu, opening hours and a table booking call-to-action.' },
  { label: 'কোচিং সেন্টার', prompt: 'এসএসসি ও এইচএসসি শিক্ষার্থীদের জন্য আমাদের কোচিং সেন্টার। কোর্স, শিক্ষক, ফি আর ভর্তির তথ্য দেখাতে চাই।' },
  { label: 'Agency portfolio', prompt: 'A digital marketing agency that runs Facebook ads and builds websites for small businesses. Show services, results, pricing and a contact form.' },
]

// ── the first build from the order's prompt (public builder page → login → preview) ──────────────────────────

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'fallback' | 'failed'
export const jobRunning = (status: string | null | undefined) => status === 'queued' || status === 'running'
const ORDER_PROMPT_ID = 'order-prompt'

/** No chat yet and the A4 job is building the site from the prompt: show the prompt and an answer with its steps */
export function startFromPrompt(state: ChatState, prompt: string | null, status: string | null | undefined, now = new Date()): ChatState {
  if (!prompt || state.messages.length > 0) return state
  const at = now.toISOString()
  const mine: Message = { id: ORDER_PROMPT_ID, role: 'user', text: prompt, status: 'ok', kind: null, attachments: [], createdAt: at, canRestore: false }
  if (!jobRunning(status)) return { ...state, messages: [mine] }
  const steps: Record<Step, StepState> = { read: 'done', design: 'active', apply: 'pending', preview: 'pending' }
  return { ...state, busy: true, messages: [mine, { ...mine, id: PENDING_ID, role: 'assistant', text: '', streaming: true, steps }] }
}

/** The A4 job finished: the site is there (or the category template, or it failed) */
export function promptBuildFinished(
  state: ChatState,
  result: { status: string; themeCopyId: string | null; credits: Credits },
  lang: 'bn' | 'en',
  now = new Date(),
): ChatState {
  if (!state.busy) return state
  const ok = result.status === 'succeeded' || result.status === 'fallback'
  const text = ok
    ? lang === 'bn'
      ? 'আপনার সাইট তৈরি হয়ে গেছে, ডানে প্রিভিউ দেখুন। কিছু বদলাতে চাইলে লিখুন, যেমন "হেডার সবুজ করো"।'
      : 'Your site is ready. Have a look at the preview, then ask for any change, like "make the header green".'
    : lang === 'bn'
      ? 'সাইট বানাতে সমস্যা হয়েছে। নিচে আবার আপনার ব্যবসার কথা লিখে পাঠান।'
      : 'Something went wrong while building. Send your description again below.'
  const done: Message = {
    id: `order-build-${now.getTime()}`,
    role: 'assistant',
    text,
    status: ok ? 'ok' : 'failed',
    kind: ok ? 'build' : null,
    attachments: [],
    createdAt: now.toISOString(),
    canRestore: false,
  }
  return {
    ...state,
    busy: false,
    messages: state.messages.map((m) => (m.id === PENDING_ID ? done : m)),
    credits: result.credits,
    themeCopyId: result.themeCopyId ?? state.themeCopyId,
    reloadKey: state.reloadKey + 1,
    built: ok || state.built,
  }
}

// ── UI language, translate prompt, and voice helpers ─────────────────────────

export type UiLang = 'en' | 'bn'
export const UI_LANG_COOKIE = 'sc_builder_lang'
export const MAX_RECORD_MS = 25_000
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024

export const AUDIO_EXT_BY_MIME: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
}

export function parseUiLang(value: string | null | undefined): UiLang | null {
  if (value === 'en' || value === 'bn') return value
  return null
}

export function readUiLangCookie(cookieHeader: string | undefined): UiLang {
  if (!cookieHeader) return 'en'
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    if (key !== UI_LANG_COOKIE) continue
    const parsed = parseUiLang(part.slice(idx + 1).trim())
    if (parsed) return parsed
  }
  return 'en'
}

/** Resolves the builder UI language: URL `?lang=` wins, then cookie, defaulting to `'en'`. */
export function resolveInitialUiLang(search: string, cookieHeader: string | undefined): UiLang {
  try {
    const fromQuery = parseUiLang(new URLSearchParams(search).get('lang'))
    if (fromQuery) return fromQuery
  } catch {
    // ignore malformed query string
  }
  return readUiLangCookie(cookieHeader)
}

export function formatUiLangCookie(lang: UiLang, isHttps: boolean): string {
  return `${UI_LANG_COOKIE}=${lang}; Path=/admin/builder; Max-Age=31536000; SameSite=Strict${isHttps ? '; Secure' : ''}`
}

/** Scoped site-translation prompt sent through the existing Gemini chat-edit flow (preserves layout, media, and Undo). */
export function buildTranslatePrompt(target: UiLang): string {
  if (target === 'bn') {
    return 'Translate all visible site text to Bangla (বাংলা, in Bengali script). Keep the exact same layout, section order, section types, block counts, colours, fonts, links, images, logo, and [placeholders]. Only translate the human-readable text copy.'
  }
  return 'Translate all visible site text to English. Keep the exact same layout, section order, section types, block counts, colours, fonts, links, images, logo, and [placeholders]. Only translate the human-readable text copy.'
}

/** Appends voice transcript into the composer draft without auto-sending, capped at `maxLen`. */
export function appendTranscript(draft: string, transcript: string, maxLen = 2000): string {
  const clean = transcript.trim()
  if (!clean) return draft
  const base = draft.trimEnd()
  const combined = base ? `${base} ${clean}` : clean
  return combined.slice(0, maxLen)
}

export function normalizeClientAudioMime(raw: string | null | undefined): { mime: string; ext: string } | null {
  if (!raw) return null
  const mime = raw.split(';')[0]?.trim().toLowerCase() ?? ''
  const ext = AUDIO_EXT_BY_MIME[mime]
  return ext ? { mime, ext } : null
}

export function pickRecordingMime(isSupported: (mime: string) => boolean): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/ogg', 'audio/mp4']
  for (const c of candidates) {
    if (isSupported(c)) return c
  }
  return ''
}

export function formatDuration(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds))
  const m = Math.floor(clamped / 60)
  const s = clamped % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
