// Chat builder check with the real AI (local only): a first message builds the site, then one Bangla and one English
// follow-up edit it. Prints what really changed in the stored theme document (leaf values before → after) and the
// reply. Exit 0 only when both edits changed the site.
//
//   cd modules/softochain && SITE_BUILD_STOREFRONT_URL=http://127.0.0.1:4399 pnpm exec tsx --env-file=../../.env scripts/test-chat-edit.ts
import { asc, eq } from 'drizzle-orm'

process.env.SOFTOCHAIN_SITE_BUILD = 'off'
process.env.SOFTOCHAIN_SWEEPER = 'off'

const { db, prepareDatabase } = await import('@shopnex/db')
await prepareDatabase()
const { shops } = await import('@shopnex/core/schema')
const sc = await import('../src')
sc.registerHooks()
sc.builderService.setStreamDelay(0)

const projectNo = 1_999_000_000 + Math.floor(Math.random() * 999_999)
const view = await sc.shopLifecycle.createPreview({
  project_no: projectNo,
  kind: 'store',
  category: 'ecommerce',
  name: 'My shop',
  prompt: null,
  language: 'bn',
  trial_hours: 1,
})

type Json = unknown
const leaves = (v: Json, path = '', out: Record<string, string> = {}) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, `${path}/${k}`, out)
  else out[path] = String(v)
  return out
}
const diff = (a: Json, b: Json) => {
  const x = leaves(a ?? {}), y = leaves(b ?? {})
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])]
  return keys.filter((k) => x[k] !== y[k]).map((k) => ({ k, from: x[k], to: y[k] }))
}

async function say(message: string) {
  let reply = ''
  let error: string | null = null
  for await (const ev of sc.builderService.chat(view.shop_id, null, { message })) {
    if (ev.type === 'delta') reply += ev.text
    if (ev.type === 'error') error = `${ev.code}: ${ev.message}`
  }
  const turns = await db.select().from(sc.softochainBuilderTurns).where(eq(sc.softochainBuilderTurns.shopId, view.shop_id)).orderBy(asc(sc.softochainBuilderTurns.createdAt))
  const last = [...turns].reverse().find((t) => t.role === 'assistant')
  return { reply, error, before: last?.before ?? null, after: last?.after ?? null, kind: last?.kind }
}

let ok = 0
try {
  const first = await say('We sell handmade leather bags and wallets in Dhaka, delivery all over Bangladesh.')
  console.log(`build: ${first.error ?? 'ok'} (${first.kind})`)
  for (const [label, message] of [
    ['bn', 'হিরো সেকশনের শিরোনাম বদলে "ঢাকার সেরা চামড়ার ব্যাগ" করো এবং প্রাইমারি রঙ গাঢ় নীল করো।'],
    ['en', 'Add a customer testimonials section and change the tagline to "Crafted to last a lifetime".'],
  ] as const) {
    const r = await say(message)
    const changes = r.before && r.after ? diff(r.before, r.after) : []
    console.log(`edit ${label}: ${r.error ?? 'ok'} (${r.kind}) changed leaves=${changes.length}`)
    console.log(`  reply: ${r.reply.slice(0, 160)}`)
    for (const c of changes.slice(0, 6)) console.log(`  ${c.k.slice(0, 70)}: ${c.from?.slice(0, 40)} -> ${c.to?.slice(0, 60)}`)
    if (!r.error && r.kind === 'edit' && changes.length) ok++
  }
  console.log(`usage: ${JSON.stringify((await sc.shopLifecycle.usage(view.shop_id, 1)) && { ok })}`)
} finally {
  await db.delete(shops).where(eq(shops.id, view.shop_id))
  console.log('throwaway shop deleted')
}
process.exit(ok === 2 ? 0 : 1)
