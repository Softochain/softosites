// Load-test server for the ingest: the real visitorsRoutes on the embedded database (or DATABASE_URL), with a small
// generated GeoIP file so every hit is geo-located. Start it, then point a load generator at POST /api/visitors/hit
// (see the README). GET /api/bench/stats reports rows stored.
process.env.DATABASE_URL ||= 'pglite:memory'
process.env.SHOPNEX_SECRET ||= 'bench-secret-bench-secret-bench-secret-01'
process.env.TENANCY_MODE = 'multi'
process.env.ROOT_DOMAIN = 'bench.test'
process.env.VISITORS_JOBS = 'off'
process.env.VISITORS_TRUSTED_HOPS = '1'

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildMmdb, city } from '../tests/mmdb-writer'

const geo = join(mkdtempSync(join(tmpdir(), 'visitors-bench-')), 'city.mmdb')
writeFileSync(geo, buildMmdb({ '103.4.144.0/22': city('BD', 'Bangladesh', 'Dhaka Division', 'Dhaka', 23.71, 90.41) }))
process.env.VISITORS_GEOIP_DB = geo

const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { db, prepareDatabase } = await import('@shopnex/db')
const { sql } = await import('drizzle-orm')
const { shops } = await import('@shopnex/core/schema')
const { visitorsRoutes } = await import('../src/routes')
const { flush, pending } = await import('../src/store')

await prepareDatabase()
await db.insert(shops).values({ id: 'bench-shop', name: 'Bench', slug: 'shop' }).onConflictDoNothing()

const app = new Hono().basePath('/api')
app.route('/', visitorsRoutes)
// rows written so far (after a flush) and rows still buffered: checks that what the load generator sent was stored
app.get('/bench/stats', async (c) => {
  await flush()
  const r = (await db.execute(sql`select count(*)::int as n, count(distinct visitor_id)::int as v, count(country)::int as geo from visitor_hits`)) as unknown as {
    rows: { n: number; v: number; geo: number }[]
  }
  return c.json({ stored: r.rows[0]!.n, visitors: r.rows[0]!.v, withCountry: r.rows[0]!.geo, buffered: pending() })
})
const port = Number(process.env.PORT ?? 3999)
serve({ fetch: app.fetch, port })
console.log(`ingest bench on http://127.0.0.1:${port}/api/visitors/hit (host shop.bench.test)`)
