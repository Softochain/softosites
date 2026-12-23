// The app's schema on the embedded database (PostgreSQL in WebAssembly), created by the committed migration, as in production.
import { sql } from 'drizzle-orm'
import { openAppDatabase } from '@shopnex/app/store'
import { migrationsFolder } from '../src/migrations'
import { SCHEMA } from '../src/schema'
import { openStore } from '../src/store'

export async function testDatabase() {
  const database = await openAppDatabase({ databaseUrl: 'pglite:memory', schema: SCHEMA })
  await database.migrate(migrationsFolder())
  const t = (name: string) => `${SCHEMA}.${name}`
  return {
    database,
    store: openStore(database.db),
    /** Empty tables, for a test that wants a clean start */
    reset: async () =>
      void (await database.db.execute(
        sql.raw(`truncate ${t('sales')}, ${t('sessions')}, ${t('held_carts')}, ${t('registers')}`),
      )),
    close: () => database.close(),
  }
}
