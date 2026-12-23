// The app's data access on its own Postgres schema (see schema.ts): registers, cash sessions with their X/Z reports, the
// log of sales and returns rung up, and held carts. Every method is scoped to a shop of an instance.
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { heldCarts, registers, sales, sessions } from './schema'

export type ShopKey = { instance: string; shopId: string }
type Db = NodePgDatabase<Record<string, never>>

export class PosStoreError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'SESSION_OPEN' | 'NO_SESSION' | 'INVALID' | 'LIMIT_REACHED',
    message: string,
  ) {
    super(message)
  }
}

export type Register = typeof registers.$inferSelect
export type Session = typeof sessions.$inferSelect
export type SaleRow = typeof sales.$inferSelect
export type HeldCart = typeof heldCarts.$inferSelect
export type TakenTender = { method: 'cash' | 'card' | 'bkash'; amountCents: number; reference: string | null }

/** The X report (any time) and Z report (at close) of a cash session: what was sold, how it was paid, what the drawer should hold */
export type SessionReport = {
  sessionId: string
  registerId: string
  openedAt: number
  closedAt: number | null
  openingFloatCents: number
  sales: number
  returns: number
  grossSalesCents: number
  discountCents: number
  taxCents: number
  refundsCents: number
  netSalesCents: number
  dueCents: number
  /** Kept per method: sales net of change, minus returns paid back that way */
  byMethod: Record<string, number>
  expectedCashCents: number
  countedCashCents: number | null
  /** Counted minus expected (null until counted) */
  overShortCents: number | null
}

const clip = (s: unknown, max: number) =>
  String(s ?? '')
    .trim()
    .slice(0, max)

/** The refusal when a shop already runs every POS outlet (active register) its plan allows */
export const outletLimitMessage = (limit: number) =>
  `Your plan allows ${limit} POS outlet${limit === 1 ? '' : 's'} (registers). Switch one off or upgrade the plan to add more.`

/** Pure: the report of a session from its sale and return rows (tests use it directly) */
export function sessionReport(
  session: Session,
  rows: SaleRow[],
  countedCashCents: number | null = null,
): SessionReport {
  const byMethod: Record<string, number> = { cash: 0, card: 0, bkash: 0 }
  let grossSalesCents = 0
  let discountCents = 0
  let taxCents = 0
  let refundsCents = 0
  let dueCents = 0
  let salesCount = 0
  let returns = 0
  for (const row of rows) {
    const tenders = (row.tenders ?? []) as TakenTender[]
    if (row.kind === 'return') {
      returns++
      refundsCents += row.totalCents
      for (const t of tenders) byMethod[t.method] = (byMethod[t.method] ?? 0) - t.amountCents
      continue
    }
    salesCount++
    grossSalesCents += row.totalCents
    discountCents += row.discountCents
    taxCents += row.taxCents
    dueCents += row.dueCents
    for (const t of tenders) byMethod[t.method] = (byMethod[t.method] ?? 0) + t.amountCents
  }
  const expectedCashCents = session.openingFloatCents + (byMethod.cash ?? 0)
  return {
    sessionId: session.id,
    registerId: session.registerId,
    openedAt: session.openedAt,
    closedAt: session.closedAt ?? null,
    openingFloatCents: session.openingFloatCents,
    sales: salesCount,
    returns,
    grossSalesCents,
    discountCents,
    taxCents,
    refundsCents,
    netSalesCents: grossSalesCents - refundsCents,
    dueCents,
    byMethod,
    expectedCashCents,
    countedCashCents,
    overShortCents: countedCashCents == null ? null : countedCashCents - expectedCashCents,
  }
}

export function openStore(db: Db) {
  const scope = (t: { instance: AnyPgColumn; shopId: AnyPgColumn }, key: ShopKey) =>
    and(eq(t.instance, key.instance), eq(t.shopId, key.shopId))

  // Refuses one more active register past the plan's outlet limit (null/undefined: unlimited). Locks the shop's registers
  // for the transaction first, so two owners adding one at once cannot both get past the count.
  async function assertOutletRoom(
    tx: Parameters<Parameters<Db['transaction']>[0]>[0],
    key: ShopKey,
    maxActive: number | null | undefined,
  ) {
    if (maxActive === null || maxActive === undefined) return
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pos-registers|${key.instance}|${key.shopId}`}))`)
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(registers)
      .where(and(scope(registers, key), eq(registers.active, true)))
    if ((row?.n ?? 0) >= maxActive) throw new PosStoreError('LIMIT_REACHED', outletLimitMessage(maxActive))
  }

  const store = {
    // --- registers ---
    async registers(key: ShopKey): Promise<Register[]> {
      return db.select().from(registers).where(scope(registers, key)).orderBy(asc(registers.createdAt))
    },

    async register(key: ShopKey, id: string): Promise<Register | null> {
      const [row] = await db
        .select()
        .from(registers)
        .where(and(scope(registers, key), eq(registers.id, id)))
      return row ?? null
    },

    /**
     * Adds or edits a register. `maxActive` is the plan's POS outlet limit (null/undefined: unlimited): adding an active
     * register, or switching an inactive one back on, past it is refused with LIMIT_REACHED. Renaming or switching off
     * always works, so a shop over its limit after a downgrade can still tidy up.
     */
    async saveRegister(
      key: ShopKey,
      input: { id?: string; name: unknown; location?: unknown; active?: unknown },
      maxActive?: number | null,
    ) {
      const name = clip(input.name, 60)
      if (!name) throw new PosStoreError('INVALID', 'A register needs a name')
      const location = clip(input.location, 120)
      const active = input.active !== false
      return db.transaction(async (tx) => {
        if (input.id) {
          const [current] = await tx
            .select()
            .from(registers)
            .where(and(scope(registers, key), eq(registers.id, input.id)))
          if (!current) throw new PosStoreError('NOT_FOUND', 'No such register')
          if (active && !current.active) await assertOutletRoom(tx, key, maxActive)
          const [row] = await tx
            .update(registers)
            .set({ name, location, active })
            .where(and(scope(registers, key), eq(registers.id, input.id)))
            .returning()
          return row!
        }
        if (active) await assertOutletRoom(tx, key, maxActive)
        const [row] = await tx
          .insert(registers)
          .values({ id: randomUUID(), ...key, name, location, active, createdAt: Date.now() })
          .returning()
        return row!
      })
    },

    /** The first register, made on first use so a new shop can sell straight away */
    async ensureRegister(key: ShopKey): Promise<Register> {
      const [first] = await store.registers(key)
      return first ?? store.saveRegister(key, { name: 'Counter 1' })
    },

    // --- sessions ---
    async openSession(key: ShopKey): Promise<Session[]> {
      return db
        .select()
        .from(sessions)
        .where(and(scope(sessions, key), isNull(sessions.closedAt)))
    },

    async currentSession(key: ShopKey, registerId: string): Promise<Session | null> {
      const [row] = await db
        .select()
        .from(sessions)
        .where(and(scope(sessions, key), eq(sessions.registerId, registerId), isNull(sessions.closedAt)))
      return row ?? null
    },

    async session(key: ShopKey, id: string): Promise<Session | null> {
      const [row] = await db
        .select()
        .from(sessions)
        .where(and(scope(sessions, key), eq(sessions.id, id)))
      return row ?? null
    },

    async startSession(key: ShopKey, registerId: string, openingFloatCents: number, user: string, now = Date.now()) {
      if (!Number.isInteger(openingFloatCents) || openingFloatCents < 0 || openingFloatCents > 1e10) {
        throw new PosStoreError('INVALID', 'Enter the cash float as a whole amount')
      }
      const register = await store.register(key, registerId)
      if (!register || !register.active) throw new PosStoreError('NOT_FOUND', 'No such register')
      if (await store.currentSession(key, registerId)) {
        throw new PosStoreError('SESSION_OPEN', 'This register is already open: close it first')
      }
      try {
        const [row] = await db
          .insert(sessions)
          .values({ id: randomUUID(), ...key, registerId, openedBy: user, openedAt: now, openingFloatCents })
          .returning()
        return row!
      } catch {
        // Two tills opening the same register at once: the partial unique index lets one through
        throw new PosStoreError('SESSION_OPEN', 'This register is already open: close it first')
      }
    },

    async sessionRows(sessionId: string): Promise<SaleRow[]> {
      return db.select().from(sales).where(eq(sales.sessionId, sessionId)).orderBy(asc(sales.createdAt))
    },

    /** X report: the open (or any) session so far, nothing changes */
    async xReport(key: ShopKey, sessionId: string): Promise<SessionReport> {
      const session = await store.session(key, sessionId)
      if (!session) throw new PosStoreError('NOT_FOUND', 'No such session')
      if (session.zReport) return session.zReport as SessionReport
      return sessionReport(session, await store.sessionRows(sessionId))
    },

    /** Z report: closes the session with the counted cash and freezes its report under the register's next Z number */
    async closeSession(key: ShopKey, sessionId: string, countedCashCents: number, user: string, note?: string) {
      if (!Number.isInteger(countedCashCents) || countedCashCents < 0) {
        throw new PosStoreError('INVALID', 'Enter the counted cash as a whole amount')
      }
      return db.transaction(async (tx) => {
        const [session] = await tx
          .select()
          .from(sessions)
          .where(and(scope(sessions, key), eq(sessions.id, sessionId)))
          .for('update')
        if (!session) throw new PosStoreError('NOT_FOUND', 'No such session')
        if (session.closedAt) throw new PosStoreError('NO_SESSION', 'This session is already closed')
        const rows = await tx.select().from(sales).where(eq(sales.sessionId, sessionId))
        const closedAt = Date.now()
        const [register] = await tx
          .update(registers)
          .set({ zCount: sql`${registers.zCount} + 1` })
          .where(eq(registers.id, session.registerId))
          .returning()
        const report = sessionReport({ ...session, closedAt }, rows, countedCashCents)
        const [closed] = await tx
          .update(sessions)
          .set({
            closedAt,
            closedBy: user,
            countedCashCents,
            zReport: report,
            zNumber: register?.zCount ?? 1,
            note: clip(note, 500) || null,
          })
          .where(eq(sessions.id, sessionId))
          .returning()
        return { session: closed!, report }
      })
    },

    async recentSessions(key: ShopKey, limit = 30): Promise<Session[]> {
      return db.select().from(sessions).where(scope(sessions, key)).orderBy(desc(sessions.openedAt)).limit(limit)
    },

    // --- the sale log ---
    async saleByKey(key: ShopKey, clientKey: string): Promise<SaleRow | null> {
      const [row] = await db
        .select()
        .from(sales)
        .where(and(scope(sales, key), eq(sales.clientKey, clientKey)))
      return row ?? null
    },

    /** Records a sale or return once per client key; a second record of the same key returns the first */
    async recordSale(
      key: ShopKey,
      row: Omit<SaleRow, 'id' | 'instance' | 'shopId' | 'createdAt'> & { createdAt?: number },
    ) {
      const [inserted] = await db
        .insert(sales)
        .values({ id: randomUUID(), ...key, createdAt: Date.now(), ...row })
        .onConflictDoNothing()
        .returning()
      return inserted ?? (await store.saleByKey(key, row.clientKey))!
    },

    async salesOfOrder(key: ShopKey, orderId: string): Promise<SaleRow[]> {
      return db
        .select()
        .from(sales)
        .where(and(scope(sales, key), eq(sales.orderId, orderId)))
        .orderBy(asc(sales.createdAt))
    },

    async recentSales(key: ShopKey, opts: { from?: number; to?: number; limit?: number } = {}): Promise<SaleRow[]> {
      const where = [scope(sales, key)]
      if (opts.from != null) where.push(gte(sales.createdAt, opts.from))
      if (opts.to != null) where.push(lt(sales.createdAt, opts.to))
      return db
        .select()
        .from(sales)
        .where(and(...where))
        .orderBy(desc(sales.createdAt))
        .limit(opts.limit ?? 50)
    },

    // --- held carts ---
    async holdCart(key: ShopKey, input: { registerId?: string | null; label: unknown; cart: unknown; user: string }) {
      const cart = input.cart as { lines?: unknown[] } | null
      if (!cart || !Array.isArray(cart.lines) || cart.lines.length === 0 || cart.lines.length > 200) {
        throw new PosStoreError('INVALID', 'Only a cart with items can be put on hold')
      }
      if (JSON.stringify(cart).length > 100_000) throw new PosStoreError('INVALID', 'This cart is too large to hold')
      const [row] = await db
        .insert(heldCarts)
        .values({
          id: randomUUID(),
          ...key,
          registerId: input.registerId ?? null,
          label: clip(input.label, 60) || `Cart ${new Date().toISOString().slice(11, 16)}`,
          cart,
          createdBy: input.user,
          createdAt: Date.now(),
        })
        .returning()
      return row!
    },

    async heldCarts(key: ShopKey): Promise<HeldCart[]> {
      return db.select().from(heldCarts).where(scope(heldCarts, key)).orderBy(desc(heldCarts.createdAt)).limit(50)
    },

    /** Resuming takes the cart off hold: it is returned and deleted at once, so two tills cannot both resume it */
    async resumeCart(key: ShopKey, id: string): Promise<HeldCart | null> {
      const [row] = await db
        .delete(heldCarts)
        .where(and(scope(heldCarts, key), eq(heldCarts.id, id)))
        .returning()
      return row ?? null
    },
  }
  return store
}

export type Store = ReturnType<typeof openStore>
