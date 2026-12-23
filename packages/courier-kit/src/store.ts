// The consignments and events the courier app remembers (shop settings and secrets live in ShopNex, not here).
import { randomBytes } from 'node:crypto'
import { and, desc, eq, notInArray, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { ShopContext } from '@shopnex/app'
import type { CourierTables } from './schema'
import type { CourierStatus, FulfilmentEventKind } from './types'

export type Consignment = {
  orderId: string
  orderNumber: number
  reference: string
  consignmentId: string | null
  trackingCode: string | null
  trackingUrl: string | null
  labelToken: string
  codAmount: number
  recipientName: string
  recipientPhone: string
  recipientAddress: string
  weightKg: string
  state: 'booking' | 'booked' | 'failed'
  status: CourierStatus
  rawStatus: string | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export type BookedFields = {
  consignmentId: string
  trackingCode?: string | null
  trackingUrl?: string | null
  status: CourierStatus
  rawStatus?: string | null
  codAmount: number
  recipientName: string
  recipientPhone: string
  recipientAddress: string
  weightKg: number
}

export const FINISHED: CourierStatus[] = ['delivered', 'returned', 'cancelled']

export function openStore(db: NodePgDatabase, t: CourierTables) {
  const c = t.consignments
  const mine = (s: Pick<ShopContext, 'instance' | 'shopId'>) => and(eq(c.instance, s.instance), eq(c.shopId, s.shopId))
  const ofOrder = (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string) => and(mine(s), eq(c.orderId, orderId))
  const row = (r: typeof c.$inferSelect): Consignment => ({
    orderId: r.orderId,
    orderNumber: r.orderNumber,
    reference: r.reference,
    consignmentId: r.consignmentId,
    trackingCode: r.trackingCode,
    trackingUrl: r.trackingUrl,
    labelToken: r.labelToken,
    codAmount: r.codAmount,
    recipientName: r.recipientName,
    recipientPhone: r.recipientPhone,
    recipientAddress: r.recipientAddress,
    weightKg: r.weightKg,
    state: r.state as Consignment['state'],
    status: r.status as CourierStatus,
    rawStatus: r.rawStatus,
    error: r.error,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  })

  return {
    /**
     * True when this call may book the order: nobody else is booking it, and it has no live consignment.
     * A failed or cancelled earlier attempt is taken over.
     */
    claim: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string, orderNumber: number, reference: string) => {
      const token = randomBytes(18).toString('base64url')
      const inserted = await db
        .insert(c)
        .values({ instance: s.instance, shopId: s.shopId, orderId, orderNumber, reference, labelToken: token, state: 'booking' })
        .onConflictDoNothing()
        .returning({ id: c.orderId })
      if (inserted.length === 1) return true
      const retaken = await db
        .update(c)
        .set({
          state: 'booking',
          status: 'booked',
          error: null,
          consignmentId: null,
          trackingCode: null,
          trackingUrl: null,
          reference,
          labelToken: token,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            ofOrder(s, orderId),
            // A booking that never finished (the app died between the courier's answer and ours) is taken over after 15 minutes
            sql`(${c.state} = 'failed' or ${c.status} = 'cancelled' or (${c.state} = 'booking' and ${c.updatedAt} < now() - interval '15 minutes'))`,
          ),
        )
        .returning({ id: c.orderId })
      return retaken.length === 1
    },
    booked: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string, f: BookedFields) => {
      await db
        .update(c)
        .set({
          state: 'booked',
          error: null,
          consignmentId: f.consignmentId,
          trackingCode: f.trackingCode ?? null,
          trackingUrl: f.trackingUrl ?? null,
          status: f.status,
          rawStatus: f.rawStatus ?? null,
          codAmount: f.codAmount,
          recipientName: f.recipientName,
          recipientPhone: f.recipientPhone,
          recipientAddress: f.recipientAddress,
          weightKg: String(f.weightKg),
          updatedAt: sql`now()`,
        })
        .where(ofOrder(s, orderId))
    },
    failed: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string, error: string) => {
      await db.update(c).set({ state: 'failed', error: error.slice(0, 500), updatedAt: sql`now()` }).where(ofOrder(s, orderId))
    },
    get: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string) => {
      const [r] = await db.select().from(c).where(ofOrder(s, orderId))
      return r ? row(r) : null
    },
    byLabelToken: async (token: string) => {
      const [r] = await db.select().from(c).where(eq(c.labelToken, token))
      return r ? row(r) : null
    },
    /** A courier's update names the parcel by its consignment id or by our reference */
    find: async (s: Pick<ShopContext, 'instance' | 'shopId'>, key: { consignmentId?: string; reference?: string }) => {
      const where = key.consignmentId
        ? and(mine(s), eq(c.consignmentId, key.consignmentId))
        : key.reference
          ? and(mine(s), eq(c.reference, key.reference))
          : undefined
      if (!where) return null
      const [r] = await db.select().from(c).where(where)
      return r ? row(r) : null
    },
    list: async (s: Pick<ShopContext, 'instance' | 'shopId'>, limit = 50) =>
      (await db.select().from(c).where(mine(s)).orderBy(desc(c.orderNumber)).limit(limit)).map(row),
    /** Moves the status only if it still is `from`: two updates racing can't both apply */
    advance: async (
      s: Pick<ShopContext, 'instance' | 'shopId'>,
      orderId: string,
      from: CourierStatus,
      to: CourierStatus,
      rawStatus: string,
    ) => {
      const done = await db
        .update(c)
        .set({ status: to, rawStatus, updatedAt: sql`now()` })
        .where(and(ofOrder(s, orderId), eq(c.status, from), eq(c.state, 'booked')))
        .returning({ id: c.orderId })
      return done.length === 1
    },
    drop: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string) => {
      await db.delete(c).where(and(ofOrder(s, orderId), eq(c.state, 'failed')))
    },
    /** Parcels the courier may still change: what polling asks about */
    active: async (s: Pick<ShopContext, 'instance' | 'shopId'>, limit = 100) =>
      (
        await db
          .select()
          .from(c)
          .where(and(mine(s), eq(c.state, 'booked'), notInArray(c.status, FINISHED)))
          .limit(limit)
      ).map(row),
    shopsWithActive: async () =>
      (await db
        .selectDistinct({ instance: c.instance, shopId: c.shopId })
        .from(c)
        .where(and(eq(c.state, 'booked'), notInArray(c.status, FINISHED)))) as { instance: string; shopId: string }[],

    /** Publishes an event once per order and kind. False: it was published before. */
    recordEvent: async (
      s: Pick<ShopContext, 'instance' | 'shopId'>,
      orderId: string,
      e: { kind: FulfilmentEventKind; status: CourierStatus; rawStatus?: string; message?: string; source: string },
    ) => {
      const done = await db
        .insert(t.events)
        .values({ instance: s.instance, shopId: s.shopId, orderId, kind: e.kind, status: e.status, rawStatus: e.rawStatus, message: e.message, source: e.source })
        .onConflictDoNothing()
        .returning({ id: t.events.id })
      return done.length === 1
    },
    eventApplied: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string, kind: FulfilmentEventKind) => {
      await db
        .update(t.events)
        .set({ applied: true })
        .where(and(eq(t.events.instance, s.instance), eq(t.events.shopId, s.shopId), eq(t.events.orderId, orderId), eq(t.events.kind, kind)))
    },
    /** An event whose order update failed is published again on the next update (or poll) */
    unapplied: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string) =>
      (
        await db
          .select({ kind: t.events.kind, status: t.events.status })
          .from(t.events)
          .where(and(eq(t.events.instance, s.instance), eq(t.events.shopId, s.shopId), eq(t.events.orderId, orderId), eq(t.events.applied, false)))
      ).map((e) => ({ kind: e.kind as FulfilmentEventKind, status: e.status as CourierStatus })),
    unappliedOrders: async () =>
      (await db
        .selectDistinct({ instance: t.events.instance, shopId: t.events.shopId, orderId: t.events.orderId })
        .from(t.events)
        .where(eq(t.events.applied, false))
        .limit(200)) as { instance: string; shopId: string; orderId: string }[],
    events: async (s: Pick<ShopContext, 'instance' | 'shopId'>, orderId: string) =>
      db
        .select()
        .from(t.events)
        .where(and(eq(t.events.instance, s.instance), eq(t.events.shopId, s.shopId), eq(t.events.orderId, orderId)))
        .orderBy(t.events.id),

    /** The shop's webhook address token: made once, then the same */
    hookToken: async (s: Pick<ShopContext, 'instance' | 'shopId'>) => {
      const [have] = await db
        .select({ token: t.hooks.token })
        .from(t.hooks)
        .where(and(eq(t.hooks.instance, s.instance), eq(t.hooks.shopId, s.shopId)))
      if (have) return have.token
      const token = randomBytes(24).toString('base64url')
      await db.insert(t.hooks).values({ token, instance: s.instance, shopId: s.shopId }).onConflictDoNothing()
      const [kept] = await db
        .select({ token: t.hooks.token })
        .from(t.hooks)
        .where(and(eq(t.hooks.instance, s.instance), eq(t.hooks.shopId, s.shopId)))
      return kept?.token ?? token
    },
    shopByHook: async (token: string) => {
      const [r] = await db.select().from(t.hooks).where(eq(t.hooks.token, token))
      return r ? { instance: r.instance, shopId: r.shopId } : null
    },
  }
}

export type Store = ReturnType<typeof openStore>
