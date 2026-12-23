// Business logic only — no HTTP / oRPC / Hono imports in this module.
// Every query is scoped by shopId; there is deliberately no unscoped variant.
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { customFieldService, type CustomFieldUpdates } from '@shopnex/custom-fields'
import { emit } from '@shopnex/webhooks'
import { customers, type NewCustomer } from './customers.schema'
import { bdMobile, placeholderEmail } from './phone'

type CustomerInput = Pick<NewCustomer, 'email' | 'name' | 'phone' | 'userId'> & { customFields?: CustomFieldUpdates }

const normalizeEmail = (email: string) => email.trim().toLowerCase()

/** How many rows the shop has, counted up to `cap`: enough to know if a list is empty or how many rows to draw, and
 * as fast for a million rows as for ten. */
export async function countUpTo(shopId: string, cap: number, conn: Conn) {
  const rows = await conn.select({ id: customers.id }).from(customers).where(eq(customers.shopId, shopId)).limit(cap)
  return rows.length
}

// `search` matches email or name (case-insensitive, substring)
export async function list(shopId: string, opts: { limit: number; offset: number; search?: string }, conn: Conn) {
  const filters: (SQL | undefined)[] = [eq(customers.shopId, shopId)]
  if (opts.search) {
    const pattern = `%${opts.search.replace(/[\\%_]/g, '\\$&')}%`
    filters.push(or(ilike(customers.email, pattern), ilike(customers.name, pattern)))
  }
  const where = and(...filters)
  const [items, [counted]] = await Promise.all([
    conn.select().from(customers).where(where).orderBy(desc(customers.createdAt)).limit(opts.limit).offset(opts.offset),
    conn.select({ total: count() }).from(customers).where(where),
  ])
  return { items, total: counted?.total ?? 0 }
}

export async function getById(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(customers)
    .where(and(eq(customers.shopId, shopId), eq(customers.id, id)))
  return row ?? null
}

export async function getByEmail(shopId: string, email: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(customers)
    .where(and(eq(customers.shopId, shopId), eq(customers.email, normalizeEmail(email))))
  return row ?? null
}

// Returns null when the email is already taken in this shop
export async function create(shopId: string, { customFields, ...input }: CustomerInput, conn: Conn) {
  const [row] = await conn
    .insert(customers)
    .values({
      ...input,
      email: normalizeEmail(input.email),
      customFields: await customFieldService.merge(shopId, 'customer', customFields ?? {}, {}, conn),
      shopId,
    })
    .onConflictDoNothing()
    .returning()
  if (row) await emit(conn, shopId, 'customer.created', () => row)
  return row ?? null
}

// Returns null when not found. Callers check email uniqueness first (getByEmail).
export async function update(
  shopId: string,
  id: string,
  {
    customFields,
    ...patch
  }: Partial<Pick<NewCustomer, 'email' | 'name' | 'phone'>> & { customFields?: CustomFieldUpdates },
  conn: Conn,
) {
  const existing = customFields ? await getById(shopId, id, conn) : null
  if (customFields && !existing) return null
  const [row] = await conn
    .update(customers)
    .set({
      ...patch,
      ...(patch.email && { email: normalizeEmail(patch.email) }),
      ...(customFields && {
        customFields: await customFieldService.merge(
          shopId,
          'customer',
          customFields,
          existing?.customFields ?? {},
          conn,
        ),
      }),
      updatedAt: new Date(),
    })
    .where(and(eq(customers.shopId, shopId), eq(customers.id, id)))
    .returning()
  if (row) await emit(conn, shopId, 'customer.updated', () => row)
  return row ?? null
}

export async function removeMany(shopId: string, ids: string[], conn: Conn) {
  if (!ids.length) return 0
  const deleted = await conn
    .delete(customers)
    .where(and(eq(customers.shopId, shopId), inArray(customers.id, ids)))
    .returning({ id: customers.id })
  return deleted.length
}

// Used by checkout: guests are matched by email within the shop
export async function findOrCreateByEmail(shopId: string, input: CustomerInput, conn: Conn) {
  const created = await create(shopId, input, conn)
  if (created) return created
  const found = await getByEmail(shopId, input.email, conn)
  if (!found) throw new Error('The customer was neither created nor found')
  return found
}

/**
 * SoftoChain: checkout without an email. A Bangladeshi buyer is matched by mobile number within the shop (their own
 * customer row, whether it was made with a real email or the phone's placeholder address); a new one is filed under the
 * placeholder address, so the email-unique index also keeps two checkouts at once from making two customers.
 * Returns null when the phone isn't a Bangladeshi mobile number.
 */
export async function findOrCreateByPhone(
  shopId: string,
  input: { phone: string; name?: string | null; email?: string | null },
  conn: Conn,
) {
  const phone = bdMobile(input.phone)
  if (!phone) return null
  const placeholder = placeholderEmail(phone)
  const [found] = await conn
    .select()
    .from(customers)
    .where(and(eq(customers.shopId, shopId), or(eq(customers.phone, phone), eq(customers.email, placeholder))))
    .orderBy(asc(customers.createdAt))
    .limit(1)
  if (found) return found
  return findOrCreateByEmail(shopId, { email: placeholder, name: input.name ?? null, phone }, conn)
}
