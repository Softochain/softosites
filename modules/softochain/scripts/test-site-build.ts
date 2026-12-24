// A4 server check: one real AI site build against the live key pool (keys are server-only, so this runs on the server).
// It makes a throwaway preview shop (project number 1999xxxxxx, never a FOSSBilling project), runs the build in the
// foreground, prints what the AI made and deletes the shop again (unless --keep).
//
//   cd /path/to/softosites/modules/softochain
//   pnpm test:site-build [--prompt "..."] [--category ecommerce] [--language bn|en] [--keep]
//
// Theme: read from the storefront at SITE_BUILD_STOREFRONT_URL (e.g. http://127.0.0.1:4321) when set, else from the
// shop's own preview address (<slug>.ROOT_DOMAIN). Exit code 0 = the AI built the site, 2 = the category template was
// used (the AI error is printed), 1 = the build failed.
import { parseArgs } from 'node:util'
import { eq } from 'drizzle-orm'

process.env.SOFTOCHAIN_SITE_BUILD = 'off' // the create must not start a background run: this script runs it itself
process.env.SOFTOCHAIN_SWEEPER = 'off'

const { values } = parseArgs({
  options: {
    prompt: {
      type: 'string',
      default: 'আমরা ঢাকায় হাতে বোনা জামদানি ও টাঙ্গাইল শাড়ি অনলাইনে বিক্রি করি, সারা দেশে ক্যাশ অন ডেলিভারি।',
    },
    category: { type: 'string', default: 'ecommerce' },
    language: { type: 'string', default: 'bn' },
    keep: { type: 'boolean', default: false },
  },
})

const { db, prepareDatabase } = await import('@shopnex/db')
await prepareDatabase() // a fresh local data directory (embedded database) needs its migrations first
const { shops } = await import('@shopnex/core/schema')
const { aiGenerations } = await import('@shopnex/ai/schema').catch(() => ({ aiGenerations: null }))
const sc = await import('../src')
sc.registerHooks() // the plan's AI limits (ai.meter) as in production

const projectNo = 1_999_000_000 + Math.floor(Math.random() * 999_999)
const kind = values.category === 'ecommerce' ? 'store' : 'site'
const view = await sc.shopLifecycle.createPreview({
  project_no: projectNo,
  kind,
  category: values.category,
  name: 'My shop',
  prompt: values.prompt,
  language: values.language,
  trial_hours: 1,
})
console.log(`preview shop ${view.shop_id} (p${projectNo}), build ${view.build?.status}`)

let code = 1
try {
  const started = Date.now()
  const outcome = await sc.siteBuild.runSiteBuild(view.shop_id)
  const [row] = await db.select().from(sc.softochainSiteBuilds).where(eq(sc.softochainSiteBuilds.shopId, view.shop_id))
  const result = (row?.result ?? {}) as {
    sections?: number
    products?: number
    themeId?: string
    name?: string
    spec?: {
      siteName?: string
      tagline?: string
      palette?: unknown
      fonts?: unknown
      sections?: { type: string }[]
      seo?: unknown
    }
  }
  console.log(`status: ${outcome.status} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  if (row?.error) console.log(`error: ${row.error}`)
  console.log(
    `theme ${result.themeId}: ${result.sections} home sections (${result.spec?.sections?.map((s) => s.type).join(', ')})`,
  )
  console.log(`site name: ${result.name} | tagline: ${result.spec?.tagline}`)
  console.log(`palette: ${JSON.stringify(result.spec?.palette)} fonts: ${JSON.stringify(result.spec?.fonts)}`)
  console.log(`draft products: ${result.products} | seo: ${JSON.stringify(result.spec?.seo)}`)
  if (row?.generationId && aiGenerations) {
    const [gen] = await db.select().from(aiGenerations).where(eq(aiGenerations.id, row.generationId))
    if (gen)
      console.log(
        `generation ${gen.id}: ${gen.status}, ${JSON.stringify((gen as { usage?: unknown }).usage ?? null)}, ${gen.durationMs} ms`,
      )
  }
  console.log(`usage now: ${JSON.stringify(await sc.shopLifecycle.usage(view.shop_id, 1))}`)
  code = outcome.status === 'succeeded' ? 0 : outcome.status === 'fallback' ? 2 : 1
} finally {
  if (values.keep) console.log(`kept: ${view.preview_url ?? view.shop_id} (delete it later)`)
  else {
    await db.delete(shops).where(eq(shops.id, view.shop_id))
    console.log('throwaway shop deleted')
  }
}
process.exit(code)
