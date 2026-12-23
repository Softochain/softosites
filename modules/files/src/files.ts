// The shop's file library (uploaded images). Business logic only; every query is scoped by shopId.
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { and, count as countFn, desc, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { defineHook } from '@shopnex/kit'
import { FilesError } from './files.errors'
import { IMAGE_TYPES, sniffImage } from './sniff'
import { activeStorage, providersFor } from './backends'
import { files, type StoredFile } from './files.schema'
import { localRoot, type StorageProvider } from './storage'

// The first segment of a file key (KEY_PATTERN); anything else never becomes a path to remove
const SHOP_DIR = /^[A-Za-z0-9_-]+$/

export const MAX_FILE_SIZE = 20 * 1024 * 1024

// Plan storage quota (SoftoChain): the listener of hook `shop.limit` throws when the file would take the shop past its
// plan's storage, in bytes; with no listener (a self-hosted install) nothing happens
const shopLimit = defineHook<{ shopId: string; resource: 'storage'; adding: number }, Conn>('shop.limit')

export type FileWithUrl = StoredFile & { url: string }

// A file always points at a backend that exists: its row is only removed with the files that use it
function providerOf(providers: Map<string, StorageProvider>, row: StoredFile) {
  const provider = providers.get(row.storage)
  if (!provider) throw new Error(`The storage ${row.storage} of file ${row.id} is gone`)
  return provider
}

// Rows of one shop, with the URL their backend serves them at
async function withUrls(shopId: string, rows: StoredFile[], conn: Conn): Promise<FileWithUrl[]> {
  const providers = await providersFor(
    shopId,
    rows.map((r) => r.storage),
    conn,
  )
  return rows.map((row) => ({ ...row, url: providerOf(providers, row).url(row.key) }))
}

export async function list(shopId: string, opts: { limit: number; offset: number }, conn: Conn) {
  const rows = await conn
    .select()
    .from(files)
    .where(eq(files.shopId, shopId))
    .orderBy(desc(files.createdAt))
    .limit(opts.limit)
    .offset(opts.offset)
  return withUrls(shopId, rows, conn)
}

export async function count(shopId: string, conn: Conn) {
  const [row] = await conn.select({ n: countFn() }).from(files).where(eq(files.shopId, shopId))
  return row?.n ?? 0
}

export async function upload(shopId: string, file: File, opts: { alt?: string | null }, conn: Conn) {
  if (file.size > MAX_FILE_SIZE) {
    throw new FilesError('FILE_TOO_LARGE', `Files can be up to ${String(MAX_FILE_SIZE / 1024 / 1024)} MB`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mimeType = sniffImage(bytes)
  if (!mimeType) throw new FilesError('UNSUPPORTED_TYPE', 'Upload a JPEG, PNG, GIF, WebP or AVIF image')
  await shopLimit.run(conn, { shopId, resource: 'storage', adding: bytes.byteLength })

  const storage = await activeStorage(shopId, conn)
  const key = `${shopId}/${randomUUID()}.${IMAGE_TYPES[mimeType]}`
  await storage.put(key, bytes, mimeType)
  try {
    const [row] = await conn
      .insert(files)
      .values({
        shopId,
        storage: storage.name,
        key,
        filename: file.name.slice(0, 255) || 'upload',
        mimeType,
        size: bytes.byteLength,
        alt: opts.alt ?? null,
      })
      .returning()
    if (!row) throw new Error('The file was not saved')
    return { ...row, url: storage.url(key) }
  } catch (error) {
    await storage.delete(key).catch(() => undefined)
    throw error
  }
}

export type StoredObject = { key: string; provider: StorageProvider }

/**
 * Every stored object of a shop with the backend that holds it (M7). Read before the shop row is deleted: the delete
 * cascades to the file rows and to the bucket settings, after which the objects could not be found any more.
 */
export async function storedObjects(shopId: string, conn: Conn): Promise<StoredObject[]> {
  const rows = await conn.select().from(files).where(eq(files.shopId, shopId))
  if (!rows.length) return []
  const providers = await providersFor(
    shopId,
    rows.map((r) => r.storage),
    conn,
  )
  return rows.flatMap((row) => {
    const provider = providers.get(row.storage)
    return provider ? [{ key: row.key, provider }] : []
  })
}

/**
 * Deletes the bytes of a purged shop: each object from its backend, then what is left of the shop's folder and resized
 * copies on the server's disk. Best effort: a failure is counted and the rest goes on (the rows are already gone).
 */
export async function deleteStoredObjects(shopId: string, objects: StoredObject[]) {
  let deleted = 0
  let failed = 0
  for (const { key, provider } of objects) {
    try {
      await provider.delete(key)
      deleted++
    } catch {
      failed++
    }
  }
  if (SHOP_DIR.test(shopId)) {
    await rm(path.join(localRoot(), shopId), { recursive: true, force: true }).catch(() => failed++)
    await rm(path.join(localRoot(), '.resized', shopId), { recursive: true, force: true }).catch(() => failed++)
  }
  return { deleted, failed }
}

// Removes the bytes too. Products still pointing at the URL show a broken image.
export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(files)
    .where(and(eq(files.shopId, shopId), eq(files.id, id)))
    .returning()
  if (!row) return null
  const provider = providerOf(await providersFor(shopId, [row.storage], conn), row)
  await provider.delete(row.key)
  return { ...row, url: provider.url(row.key) }
}
