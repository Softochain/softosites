// Settings → Payments: the methods a shop offers at checkout. Manual ones (bank transfer, cash on delivery…) are made by
// staff here; a payments app's method is registered by the app (methods.ts). Every query is scoped by shopId.
import { and, asc, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { only } from './rows'
import { paymentMethods, type PaymentMethod } from './payments.schema'
import { PaymentError } from './payments.errors'
import { normalizeBdMobile } from './wallet'

export type PaymentMethodInput = Pick<
  typeof paymentMethods.$inferInsert,
  'name' | 'additionalDetails' | 'instructions' | 'active' | 'kind' | 'walletNumber'
>

// SoftoChain: a bKash Personal method keeps a valid number (stored as 01XXXXXXXXX); other kinds keep none
function checkWallet(kind: PaymentMethod['kind'] | undefined, walletNumber: string | null | undefined) {
  if (kind !== 'bkash_personal') return null
  const number = normalizeBdMobile(walletNumber)
  if (!number) throw new PaymentError('WALLET_NOT_SET_UP', 'Enter your bKash personal number (01XXXXXXXXX)')
  return number
}

export async function list(shopId: string, opts: { activeOnly?: boolean }, conn: Conn): Promise<PaymentMethod[]> {
  return conn
    .select()
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.shopId, shopId),
        opts.activeOnly ? eq(paymentMethods.active, true) : undefined,
        opts.activeOnly ? eq(paymentMethods.ready, true) : undefined,
      ),
    )
    .orderBy(asc(paymentMethods.position), asc(paymentMethods.createdAt))
}

export async function create(shopId: string, input: PaymentMethodInput, conn: Conn) {
  return only(
    await conn
      .insert(paymentMethods)
      .values({ ...input, walletNumber: checkWallet(input.kind, input.walletNumber), shopId, provider: 'manual' })
      .returning(),
  )
}

export async function update(shopId: string, id: string, patch: Partial<PaymentMethodInput>, conn: Conn) {
  // The kind and number are checked together, as they will be saved
  let wallet: { walletNumber?: string | null } = {}
  if (patch.kind !== undefined || patch.walletNumber !== undefined) {
    const [current] = await conn
      .select({ kind: paymentMethods.kind, walletNumber: paymentMethods.walletNumber, provider: paymentMethods.provider })
      .from(paymentMethods)
      .where(and(eq(paymentMethods.shopId, shopId), eq(paymentMethods.id, id)))
    if (!current) return null
    if (current.provider !== 'manual' && patch.kind && patch.kind !== 'standard')
      throw new PaymentError('WALLET_NOT_SET_UP', "A payments app's method can't ask for a bKash payment")
    const kind = patch.kind ?? current.kind
    wallet = { walletNumber: checkWallet(kind, patch.walletNumber !== undefined ? patch.walletNumber : current.walletNumber) }
  }
  const [method] = await conn
    .update(paymentMethods)
    .set({ ...patch, ...wallet, updatedAt: new Date() })
    .where(and(eq(paymentMethods.shopId, shopId), eq(paymentMethods.id, id)))
    .returning()
  return method ?? null
}

// Orders keep the method's name and instructions (snapshot). A payments app's method goes when the app is
// uninstalled, not from here (it would just configure it again).
export async function remove(shopId: string, id: string, conn: Conn) {
  const [method] = await conn
    .delete(paymentMethods)
    .where(and(eq(paymentMethods.shopId, shopId), eq(paymentMethods.id, id), eq(paymentMethods.provider, 'manual')))
    .returning()
  return method ?? null
}
