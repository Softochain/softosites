// Chat builder check with the real AI (local only). Two sites: one built in Bangla and edited in English, one built in
// English and edited in Bangla. Each edit asks for ONE change in the hero; the check proves that only that part
// changed: every other value of the stored theme document (and every untouched section's id) is byte-identical, and the
// language of the untouched text did not change. Exit 0 only when both scenarios pass.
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


type Json = unknown
const leaves = (v: Json, path = '', out: Record<string, string> = {}) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, `${path}/${k}`, out)
  else out[path] = String(v)
  return out
}
const BN = /[\u0980-\u09FF]/
async function scenario(name: string, buildMsg: string, editMsg: string, expect: RegExp, siteLang: 'bn' | 'en') {
  const projectNo = 1_999_000_000 + Math.floor(Math.random() * 999_999)
  const view = await sc.shopLifecycle.createPreview({ project_no: projectNo, kind: 'store', category: 'ecommerce', name: 'My shop', prompt: null, language: siteLang, trial_hours: 1 })
  const say = async (message: string) => {
    let error: string | null = null
    for await (const ev of sc.builderService.chat(view.shop_id, null, { message })) if (ev.type === 'error') error = `${ev.code}: ${ev.message}`
    const turns = await db.select().from(sc.softochainBuilderTurns).where(eq(sc.softochainBuilderTurns.shopId, view.shop_id)).orderBy(asc(sc.softochainBuilderTurns.createdAt))
    const last = [...turns].reverse().find((t) => t.role === 'assistant')
    return { error, kind: last?.kind, before: last?.before, after: last?.after }
  }
  try {
    const built = await say(buildMsg)
    console.log(`[${name}] build: ${built.error ?? 'ok'} (${built.kind})`)
    const edit = await say(editMsg)
    console.log(`[${name}] edit: ${edit.error ?? 'ok'} (${edit.kind})`)
    if (edit.error || edit.kind !== 'edit' || !edit.before || !edit.after) return false
    const a = leaves(edit.before), b = leaves(edit.after)
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    const changed = keys.filter((k) => a[k] !== b[k])
    const sections = (edit.before as any).pages.home.sections as { type: string }[]
    const hero = sections.findIndex((x) => x.type === 'lib-hero')
    const outside = changed.filter((k) => !k.startsWith(`/pages/home/sections/${hero}/`))
    const inHero = changed.filter((k) => k.startsWith(`/pages/home/sections/${hero}/`))
    const matched = inHero.some((k) => expect.test(b[k] ?? ''))
    // the text that was not touched keeps its language
    const untouchedText = keys.filter((k) => !inHero.includes(k) && /settings\//.test(k) && /[A-Za-z\u0980-\u09FF]{3}/.test(a[k] ?? '') && !/\/(icon|image|link|url|color|font)/i.test(k))
    const langKept = untouchedText.filter((k) => BN.test(a[k]!) === BN.test(b[k] ?? ''))
    console.log(`[${name}] changed values: ${changed.length} | in the hero: ${inHero.length} | outside the hero: ${outside.length} | requested text present: ${matched}`)
    for (const k of inHero.slice(0, 4)) console.log(`   ${k.replace('/pages/home/sections/', '')}: ${a[k]?.slice(0, 40)} -> ${b[k]?.slice(0, 50)}`)
    for (const k of outside.filter((k) => !/\/(id)$/.test(k)).slice(0, 8)) console.log(`   OUTSIDE ${k}: ${a[k]?.slice(0, 40)} -> ${b[k]?.slice(0, 40)}`)
    console.log(`[${name}] untouched text values keeping their language: ${langKept.length}/${untouchedText.length}`)
    return outside.length === 0 && matched && langKept.length === untouchedText.length
  } finally {
    await db.delete(shops).where(eq(shops.id, view.shop_id))
  }
}

const results = [
  await scenario('bn site, english edit', 'আমরা ঢাকায় হাতে বোনা জামদানি ও টাঙ্গাইল শাড়ি অনলাইনে বিক্রি করি, সারা দেশে ক্যাশ অন ডেলিভারি।', 'Change the heading of the hero section to "Handwoven Jamdani, Delivered".', /Handwoven Jamdani, Delivered/, 'bn'),
  await scenario('en site, bangla edit', 'We sell handmade leather bags and wallets in Dhaka, delivery all over Bangladesh.', 'হিরো সেকশনের শিরোনাম বদলে "ঢাকার সেরা চামড়ার ব্যাগ" করো।', /ঢাকার সেরা চামড়ার ব্যাগ/, 'en'),
]
console.log(`RESULT: ${results.map((r) => (r ? 'PASS' : 'FAIL')).join(', ')}`)
process.exit(results.every(Boolean) ? 0 : 1)
