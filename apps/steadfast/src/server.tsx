// Steadfast for ShopNex: book parcels from orders, track them, sync status back. All the logic lives in
// @shopnex/courier-kit; this file names the courier. Env: STEADFAST_APP_URL, STEADFAST_APP_KEY, APP_DATABASE_URL.
import { readFileSync } from 'node:fs'
import { startCourierApp } from '@shopnex/courier-kit'
import { steadfast } from './adapter'
import { migrationsFolder } from './migrations'
import { SCHEMA } from './schema'

await startCourierApp({
  adapter: steadfast,
  envPrefix: 'STEADFAST',
  defaultPort: 5500,
  schema: SCHEMA,
  migrationsFolder,
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
})
