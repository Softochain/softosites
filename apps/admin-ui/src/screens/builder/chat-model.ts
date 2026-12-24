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
