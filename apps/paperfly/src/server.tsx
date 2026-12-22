// Paperfly for ShopNex: book parcels from orders, track them, sync status back. All the logic lives in
// @shopnex/courier-kit; this file names the courier. Env: PAPERFLY_APP_URL, PAPERFLY_APP_KEY, APP_DATABASE_URL.
import { readFileSync } from 'node:fs'
import { startCourierApp } from '@shopnex/courier-kit'
import { paperfly } from './adapter'
import { migrationsFolder } from './migrations'
import { SCHEMA } from './schema'

await startCourierApp({
  adapter: paperfly,
  envPrefix: 'PAPERFLY',
  defaultPort: 5700,
  schema: SCHEMA,
  migrationsFolder,
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
})
