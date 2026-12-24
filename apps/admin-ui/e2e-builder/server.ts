// Test server for the AI builder screen (browser tests and screenshots, never production):
//   /api/rpc/*  a mock of admin.builder.{state,chat,undo,restore,publish}, admin.themes.previewToken and admin.files.upload
//               served by oRPC's real RPC handler, so the screen talks the same protocol (event streams included)
//   /sf/*       a stand-in storefront for the preview iframe: it renders the current draft (name, colour, sections) and
//               speaks the theme-preview protocol (says "ready", reloads on "reload")
//   everything else: Vite serving the harness page (index.html → harness.tsx)
// The "AI" is deterministic: it reads the message for a colour, "pricing" and the business, so tests can assert on it.
//   PORT=4317 tsx apps/admin-ui/e2e-builder/server.ts
import { createServer as createHttp } from 'node:http'
import { fileURLToPath } from 'node:url'
import { os } from '@orpc/server'
import { RPCHandler } from '@orpc/server/node'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createServer as createVite } from 'vite'

const PORT = Number(process.env.PORT ?? 4317)
const ORIGIN = `http://localhost:${PORT}`
const here = fileURLToPath(new URL('.', import.meta.url))

type Doc = { name: string; color: string; sections: string[] }
type Turn = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: 'ok' | 'failed'
  kind: 'build' | 'edit' | null
  attachments: string[]
  createdAt: string
  canRestore: boolean
  before?: Doc | null
  after?: Doc | null
}

const COLORS: Record<string, string> = { green: '#15803d', সবুজ: '#15803d', blue: '#1d4ed8', নীল: '#1d4ed8', red: '#b91c1c', লাল: '#b91c1c', purple: '#7e22ce' }

let state = fresh()
function fresh() {
  return {
    turns: [] as Turn[],
    draft: null as Doc | null,
    published: null as Doc | null,
    builds: 0,
    edits: 0,
    limits: { builds: 5, edits: Number(process.env.EDIT_LIMIT ?? 20) },
    /** Public page flow: the order's prompt and the A4 job building from it */
    prompt: null as string | null,
    job: null as null | 'running' | 'succeeded',
    n: 0,
    /** on a paid plan (the default, draft + Publish) or a public preview (edits show at once, Publish needs a plan) */
    paid: true,
    daysLeft: 7,
  }
}
const at = () => new Date(Date.UTC(2026, 11, 24, 4, 0, state.n++)).toISOString().replace(/\.\d{3}Z$/, 'Z')
const pub = (t: Turn) => ({ ...t, before: undefined, after: undefined })
const credits = () => ({ builds: { used: state.builds, limit: state.limits.builds }, edits: { used: state.edits, limit: state.limits.edits } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function design(message: string, base: Doc | null): Doc {
  const lower = message.toLowerCase()
  const doc: Doc = base ? structuredClone(base) : { name: 'My shop', color: '#0f766e', sections: ['Hero', 'Featured products', 'Why us', 'FAQ'] }
  if (!base) {
    if (/sari|শাড়ি/.test(lower)) doc.name = 'Rongin Sari Ghor'
    else if (/restaurant|রেস্টুরেন্ট/.test(lower)) doc.name = 'Dhanmondi Kitchen'
    else doc.name = 'Notun Dokan'
  }
  for (const [word, hex] of Object.entries(COLORS)) if (lower.includes(word)) doc.color = hex
  if (/pricing|প্রাইসিং|দাম/.test(lower) && !doc.sections.includes('Pricing')) doc.sections.splice(doc.sections.length - 1, 0, 'Pricing')
  return doc
}

const builder = {
  state: os.handler(() => ({
    managed: true,
    shopName: state.draft?.name ?? 'My shop',
    language: process.env.LANG_BN ? 'bn' : 'en',
    category: 'ecommerce',
    ecommerce: true,
    storefrontUrl: `${ORIGIN}/sf`,
    themeCopyId: state.draft ? 'copy-1' : null,
    build: state.job ? { status: state.job, updated_at: '2026-12-24T04:00:00Z' } : null,
    prompt: state.prompt,
    credits: credits(),
    unpublished: JSON.stringify(state.draft) !== JSON.stringify(state.published),
    site: {
      status: state.paid ? 'active' : 'trial',
      plan: state.paid ? 'store' : null,
      published: state.paid,
      previewUrl: `${ORIGIN}/sf`,
      previewReady: true,
      previewEndsAt: state.paid ? null : '2026-12-31T04:00:00Z',
      daysLeft: state.paid ? null : state.daysLeft,
      expiringSoon: !state.paid && state.daysLeft <= 2,
      checkoutUrl: `${ORIGIN}/client/sites/10088/go-live`,
    },
    turns: state.turns.map(pub),
  })),
  chat: os.handler(async function* ({ input }) {
    const { message, attachments = [] } = input as { message: string; attachments?: { url: string }[] }
    const user: Turn = { id: `u${state.n}`, role: 'user', text: message, status: 'ok', kind: null, attachments: attachments.map((a) => a.url), createdAt: at(), canRestore: false }
    state.turns.push(user)
    yield { type: 'turn', turn: pub(user) }
    const kind = state.draft ? 'edit' : 'build'
    const used = kind === 'build' ? state.builds : state.edits
    const limit = kind === 'build' ? state.limits.builds : state.limits.edits
    for (const step of ['read', 'design'] as const) {
      yield { type: 'step', step, state: 'active' }
      if (step === 'design' && used >= limit) {
        const text = `You've used today's AI ${kind}s on your plan. Try again tomorrow or upgrade your plan.`
        state.turns.push({ id: `f${state.n}`, role: 'assistant', text, status: 'failed', kind: null, attachments: [], createdAt: at(), canRestore: false })
        yield { type: 'error', code: 'limit', message: text, credits: credits() }
        return
      }
      await sleep(Number(process.env.STEP_MS ?? 250))
      yield { type: 'step', step, state: 'done' }
    }
    if (/fail please/i.test(message)) {
      const text = "The AI couldn't answer just now. Nothing on your site changed. Please send it again."
      state.turns.push({ id: `f${state.n}`, role: 'assistant', text, status: 'failed', kind: null, attachments: [], createdAt: at(), canRestore: false })
      yield { type: 'error', code: 'ai', message: text, credits: credits() }
      return
    }
    yield { type: 'step', step: 'apply', state: 'active' }
    const before = state.draft
    const after = design(message, before)
    if (kind === 'build') {
      state.builds++
      state.published = after
    } else state.edits++
    state.draft = after
    if (!state.paid) state.published = after
    yield { type: 'step', step: 'apply', state: 'done' }
    const reply =
      kind === 'build'
        ? `I built "${after.name}".\nThe home page has ${after.sections.length} sections: ${after.sections.join(', ')}.\nMain colour ${after.color}. Have a look at the preview. Ask for any change, like "make the header green" or "add a pricing section".`
        : `Done, I applied your change.\nThe home page has ${after.sections.length} sections: ${after.sections.join(', ')}.\nMain colour ${after.color}. Check the preview. When you like it, press Publish to put it on your live site.`
    const turn: Turn = { id: `a${state.n}`, role: 'assistant', text: reply, status: 'ok', kind, attachments: [], createdAt: at(), canRestore: true, before, after }
    state.turns.push(turn)
    yield { type: 'step', step: 'preview', state: 'active' }
    const words = reply.split(/(\s+)/)
    for (let i = 0; i < words.length; i += 6) {
      yield { type: 'delta', text: words.slice(i, i + 6).join('') }
      await sleep(Number(process.env.WORD_MS ?? 30))
    }
    yield { type: 'step', step: 'preview', state: 'done' }
    yield { type: 'done', turn: pub(turn), credits: credits(), themeCopyId: 'copy-1' }
  }),
  restore: os.handler(({ input }) => {
    const { turnId, which } = input as { turnId: string; which: 'before' | 'after' }
    const t = state.turns.find((x) => x.id === turnId)
    const doc = t?.[which]
    if (!t || !doc) throw new Error('That version cannot be restored')
    const step: Turn = { id: `r${state.n}`, role: 'assistant', text: `Restored the version from ${t.createdAt.slice(11, 16)} UTC.`, status: 'ok', kind: null, attachments: [], createdAt: at(), canRestore: true, before: state.draft, after: doc }
    state.draft = doc
    state.turns.push(step)
    return pub(step)
  }),
  undo: os.handler(() => {
    const last = [...state.turns].reverse().find((t) => t.role === 'assistant' && t.status === 'ok')
    if (!last?.before) return { turn: null }
    const step: Turn = { id: `r${state.n}`, role: 'assistant', text: 'Undone: back to how it was before the last change.', status: 'ok', kind: null, attachments: [], createdAt: at(), canRestore: true, before: state.draft, after: last.before }
    state.draft = last.before
    state.turns.push(step)
    return { turn: pub(step) }
  }),
  publish: os.handler(() => {
    if (!state.paid) return { published: false, reason: 'subscription_required', storefrontUrl: `${ORIGIN}/sf`, checkoutUrl: `${ORIGIN}/client/sites/10088/go-live` }
    state.published = state.draft
    return { published: true, storefrontUrl: `${ORIGIN}/sf` }
  }),
}
const domainState: { row: null | { domain: string; verified: boolean } } = { row: null }
const view = () => domainState.row && { domain: domainState.row.domain, status: domainState.row.verified ? 'verified' : 'pending', verified_at: null, challenge_host: '_shopnex-challenge.' + domainState.row.domain, records: [{ type: 'A', name: '@', value: '203.0.113.7' }, { type: 'TXT', name: '_shopnex-challenge', value: 'tok123' }] }
const domain = {
  get: os.handler(() => ({ unpaid: !state.paid, buyUrl: `${ORIGIN}/domains`, domain: view() })),
  connect: os.handler(({ input }: { input: { domain: string } }) => {
    if (!state.paid) throw new Error('Subscribe to a plan before connecting a domain.')
    domainState.row = { domain: input.domain.toLowerCase(), verified: false }
    return view()
  }),
  check: os.handler(() => { if (domainState.row) domainState.row.verified = true; return view() }),
  remove: os.handler(() => { domainState.row = null; return { ok: true } }),
}
const router = {
  admin: {
    builder: { ...builder, domain },
    themes: { previewToken: os.handler(() => ({ token: 'preview-token' })) },
    files: { upload: os.handler(() => ({ url: `${ORIGIN}/sf/logo.svg`, alt: null })) },
  },
}
const rpc = new RPCHandler(router)

function storefront(path: string): { type: string; body: string } {
  if (path.startsWith('/sf/logo.svg')) {
    return { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#be123c"/><text x="32" y="42" font-size="28" text-anchor="middle" fill="#fff" font-family="sans-serif">R</text></svg>' }
  }
  const d = state.draft ?? { name: 'My shop', color: '#64748b', sections: [] }
  const blocks = d.sections
    .map((s) => {
      if (s === 'Hero') return `<section class="hero"><h1>${d.name}</h1><p>Handwoven saris from Tangail, delivered across Bangladesh.</p><a class="btn">Shop now</a></section>`
      if (s === 'Pricing') return `<section id="pricing"><h2>Pricing</h2><div class="grid">${['Basic ৳1,200', 'Classic ৳2,500', 'Jamdani ৳4,500'].map((p) => `<div class="card"><b>${p}</b><p>Free delivery in Dhaka</p></div>`).join('')}</div></section>`
      if (s === 'Featured products') return `<section><h2>Featured products</h2><div class="grid">${['Red jamdani', 'Blue tangail', 'Cotton taant'].map((p) => `<div class="card"><div class="img"></div><b>${p}</b></div>`).join('')}</div></section>`
      return `<section><h2>${s}</h2><p>${s === 'FAQ' ? 'Delivery takes 2–4 days. Cash on delivery everywhere.' : 'Woven by hand, checked by us, packed with care.'}</p></section>`
    })
    .join('')
  return {
    type: 'text/html; charset=utf-8',
    body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      body{margin:0;font-family:system-ui,sans-serif;color:#1f2937}header{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;background:${d.color};color:#fff}
      header b{font-size:18px}nav a{color:#fff;margin-left:14px;font-size:14px}.hero{padding:56px 20px;background:linear-gradient(135deg,${d.color}22,#fff)}
      .hero h1{font-size:clamp(28px,5vw,44px);margin:0 0 8px}.btn{display:inline-block;margin-top:14px;padding:10px 18px;border-radius:999px;background:${d.color};color:#fff}
      section{padding:28px 20px}h2{margin:0 0 12px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}.card{border:1px solid #e5e7eb;border-radius:12px;padding:12px}
      .img{height:90px;border-radius:8px;background:${d.color}33;margin-bottom:8px}footer{padding:20px;background:#111827;color:#9ca3af;font-size:13px}
      </style></head><body data-color="${d.color}" data-sections="${d.sections.join('|')}"><header><b>${d.name}</b><nav><a>Home</a><a>Shop</a><a>About</a></nav></header>${blocks}<footer>© ${d.name}</footer>
      <script>
        parent.postMessage({ source: 'shopnex-theme-preview', type: 'ready' }, '*')
        addEventListener('message', (e) => { if (e.data && e.data.source === 'shopnex-theme-editor' && e.data.type === 'reload') location.reload() })
      </script></body></html>`,
  }
}

const vite = await createVite({
  root: here,
  configFile: false,
  appType: 'spa',
  logLevel: 'warn',
  server: { middlewareMode: true, hmr: false },
  resolve: { tsconfigPaths: true, alias: [
      { find: /^@\/lib\/brand$/, replacement: fileURLToPath(new URL('./brand-stub.ts', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('../src', import.meta.url)) },
    ] } as never,
  plugins: [tailwindcss(), react()],
  // Only the harness's own imports: scanning the app would pull TanStack Start's server entry into the browser bundle
  optimizeDeps: { entries: ['harness.tsx'], exclude: ['@tanstack/react-start', '@tanstack/start-server-core', '@tanstack/start-client-core'] },
})

createHttp(async (req, res) => {
  const url = req.url ?? '/'
  if (url.startsWith('/__limit')) {
    state.limits.edits = Number(new URL(url, ORIGIN).searchParams.get('edits') ?? 20)
    res.end('ok')
    return
  }
  if (url.startsWith('/__order')) {
    // As if the public page created the preview: the A4 job builds from the prompt for a couple of seconds
    state = fresh()
    state.prompt = new URL(url, ORIGIN).searchParams.get('prompt') ?? 'A sari shop'
    state.job = 'running'
    setTimeout(() => {
      state.draft = design(state.prompt!, null)
      state.published = state.draft
      state.builds++
      state.job = 'succeeded'
    }, Number(process.env.ORDER_MS ?? 3500))
    res.end('ok')
    return
  }
  if (url.startsWith('/__reset')) {
    state = fresh()
    const q = new URL(url, 'http://x').searchParams
    if (q.get('paid') === '0') state.paid = false
    if (q.get('days')) state.daysLeft = Number(q.get('days'))
    res.end('ok')
    return
  }
  if (url.startsWith('/api/rpc')) {
    const { matched } = await rpc.handle(req, res, { prefix: '/api/rpc', context: {} })
    if (matched) return
    res.statusCode = 404
    res.end('no such procedure')
    return
  }
  if (url.startsWith('/sf')) {
    const page = storefront(url)
    res.setHeader('content-type', page.type)
    res.end(page.body)
    return
  }
  vite.middlewares(req, res)
}).listen(PORT, () => console.log(`builder harness on ${ORIGIN}/`))
