// SoftoChain (WS-2): cash on delivery rules for Bangladeshi shops. Business logic only.
//
// A shop can ask cash-on-delivery buyers to pay part of the order online first (the delivery charge, a percentage
// or a fixed amount) and collect the rest in cash, refuse COD above an amount or for blocked phone numbers, and
// require the advance for a buyer's first order or for large orders. The decision is taken once, inside the
// transaction that places the order, and kept in order_risk_assessments with the flags it raised.
//
// assessCod is pure (no database): the maths the tests pin down. applyCodPolicy reads the policy and the buyer's
// history and records the decision; the payment step (payment-step.ts) then starts the advance payment.
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { orders } from '@shopnex/orders/schema'
import { PaymentError } from './payments.errors'
import {
  COD_ADVANCE_MODES,
  codPolicies,
  orderRiskAssessments,
  paymentMethods,
  type CodAdvanceMode,
  type CodPolicy,
  type OrderRiskAssessment,
  type PaymentMethod,
} from './payments.schema'

export type CodFlag =
  | 'first_order'
  | 'high_value'
  | 'max_cod_exceeded'
  | 'blocked_phone'
  | 'invalid_phone'
  | 'advance_unavailable'

export type CodDecision = 'cod' | 'advance' | 'blocked'

export type CodRules = Pick<
  CodPolicy,
  | 'advanceMode'
  | 'advancePercent'
  | 'advanceFixedCents'
  | 'maxCodCents'
  | 'requireAdvanceFirstOrder'
  | 'requireAdvanceAboveCents'
  | 'blockedPhones'
>

export type CodAssessment = {
  decision: CodDecision
  flags: CodFlag[]
  /** Paid online before the order ships */
  advanceCents: number
  /** Collected in cash on delivery */
  codCents: number
  /** Normalised (8801XXXXXXXXX), or null when the number isn't a Bangladeshi mobile number */
  phone: string | null
  /** decision 'blocked': why, shown to the buyer */
  reason?: string
}

/**
 * A Bangladeshi mobile number in one form, 8801XXXXXXXXX (operator digit 3-9), or null. Accepts 01XXXXXXXXX,
 * +8801…, 8801…, 008801… with spaces or dashes.
 */
export function normalizeBdPhone(input: string | null | undefined): string | null {
  if (!input) return null
  let digits = input.replace(/[^\d]/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.startsWith('880')) digits = digits.slice(2)
  return /^01[3-9]\d{8}$/.test(digits) ? `88${digits}` : null
}

/** The forms a normalised number may have been typed in, to find a buyer's earlier orders */
export const phoneVariants = (normalized: string) => {
  const local = normalized.slice(2)
  return [local, normalized, `+${normalized}`, `00${normalized}`]
}

/** ceil(total × percent / 100) in integer cents: a percentage advance never comes out a fraction of a poisha short */
export const percentOf = (totalCents: number, percent: number) => Math.ceil((totalCents * percent) / 100)

// When an advance is required but the shop's mode asks for none: the delivery charge, else 10% of the order
export const FALLBACK_PERCENT = 10

/**
 * The COD decision for one order. Pure.
 *   - blocked: the phone is on the block list, or the total is above maxCodCents (the buyer pays fully online instead)
 *   - advance: part (or all) is paid online first; the rest is cash on delivery
 *   - cod: all of it in cash
 */
export function assessCod(
  rules: CodRules,
  order: { totalCents: number; shippingCents: number; phone: string | null; firstOrder: boolean },
): CodAssessment {
  const total = Math.max(0, Math.trunc(order.totalCents))
  const shipping = Math.max(0, Math.trunc(order.shippingCents))
  const phone = normalizeBdPhone(order.phone)
  const flags: CodFlag[] = []
  if (!phone) flags.push('invalid_phone')

  const blocked = (flag: CodFlag, reason: string): CodAssessment => ({
    decision: 'blocked',
    flags: [...flags, flag],
    advanceCents: 0,
    codCents: 0,
    phone,
    reason,
  })
  if (phone && rules.blockedPhones.some((p) => normalizeBdPhone(p) === phone)) {
    return blocked('blocked_phone', 'Cash on delivery is not available for this phone number. Please pay online.')
  }
  if (rules.maxCodCents !== null && total > rules.maxCodCents) {
    return blocked('max_cod_exceeded', 'Cash on delivery is not available for an order this large. Please pay online.')
  }

  let advance = baseAdvance(rules.advanceMode, rules, total, shipping)
  let required = false
  if (rules.requireAdvanceFirstOrder && order.firstOrder) {
    flags.push('first_order')
    required = true
  }
  if (rules.requireAdvanceAboveCents !== null && total > rules.requireAdvanceAboveCents) {
    flags.push('high_value')
    required = true
  }
  if (required && advance <= 0) advance = shipping > 0 ? shipping : percentOf(total, FALLBACK_PERCENT)
  advance = Math.min(Math.max(0, advance), total)
  return {
    decision: advance > 0 ? 'advance' : 'cod',
    flags,
    advanceCents: advance,
    codCents: total - advance,
    phone,
  }
}

function baseAdvance(mode: CodAdvanceMode, rules: CodRules, total: number, shipping: number) {
  switch (mode) {
    case 'delivery_charge':
      return shipping
    case 'percent':
      return percentOf(total, Math.min(100, Math.max(0, rules.advancePercent)))
    case 'fixed':
      return Math.max(0, rules.advanceFixedCents)
    default:
      return 0
  }
}

// --- policy (Settings → Payments → Cash on delivery) ---

export type CodPolicyInput = Partial<Omit<CodPolicy, 'shopId' | 'updatedAt'>>

const DEFAULTS: Omit<CodPolicy, 'shopId' | 'updatedAt'> = {
  codMethodIds: [],
  advanceMethodId: null,
  advanceMode: 'none',
  advancePercent: 0,
  advanceFixedCents: 0,
  maxCodCents: null,
  requireAdvanceFirstOrder: false,
  requireAdvanceAboveCents: null,
  blockedPhones: [],
}

/** The shop's policy, or the defaults (no advance, no limits) when it never saved one */
export async function getPolicy(shopId: string, conn: Conn): Promise<CodPolicy & { saved: boolean }> {
  const [row] = await conn.select().from(codPolicies).where(eq(codPolicies.shopId, shopId))
  return row ? { ...row, saved: true } : { ...DEFAULTS, shopId, updatedAt: new Date(0), saved: false }
}

export function validatePolicy(input: CodPolicyInput) {
  if (input.advanceMode !== undefined && !COD_ADVANCE_MODES.includes(input.advanceMode))
    throw new PaymentError('COD_NOT_ALLOWED', 'Unknown advance mode')
  if (input.advancePercent !== undefined && (input.advancePercent < 0 || input.advancePercent > 100))
    throw new PaymentError('COD_NOT_ALLOWED', 'The advance percentage must be between 0 and 100')
  for (const v of [input.advanceFixedCents, input.maxCodCents, input.requireAdvanceAboveCents]) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0))
      throw new PaymentError('COD_NOT_ALLOWED', 'Amounts must be whole, non-negative numbers of cents')
  }
}

/** Saves the policy. Blocked phones are stored normalised; numbers that aren't Bangladeshi mobiles are dropped. */
export async function setPolicy(shopId: string, input: CodPolicyInput, conn: Conn) {
  validatePolicy(input)
  const current = await getPolicy(shopId, conn)
  const blockedPhones =
    input.blockedPhones === undefined
      ? current.blockedPhones
      : [...new Set(input.blockedPhones.map(normalizeBdPhone).filter((p): p is string => Boolean(p)))]
  const ids = [...(input.codMethodIds ?? []), ...(input.advanceMethodId ? [input.advanceMethodId] : [])]
  if (ids.length) {
    const owned = await conn
      .select({ id: paymentMethods.id })
      .from(paymentMethods)
      .where(and(eq(paymentMethods.shopId, shopId), inArray(paymentMethods.id, ids)))
    if (owned.length !== new Set(ids).size)
      throw new PaymentError('COD_NOT_ALLOWED', 'A chosen payment method does not belong to this shop')
  }
  const { saved: _saved, shopId: _shop, updatedAt: _u, ...base } = current
  const values = { ...base, ...input, blockedPhones, shopId, updatedAt: new Date() }
  const [row] = await conn
    .insert(codPolicies)
    .values(values)
    .onConflictDoUpdate({ target: codPolicies.shopId, set: values })
    .returning()
  return row!
}

/** The COD decision recorded for an order, or null (not a COD order, or placed before the policy existed) */
export async function riskOf(shopId: string, orderId: string, conn: Conn): Promise<OrderRiskAssessment | null> {
  const [row] = await conn
    .select()
    .from(orderRiskAssessments)
    .where(and(eq(orderRiskAssessments.shopId, shopId), eq(orderRiskAssessments.orderId, orderId)))
  return row ?? null
}

// --- applying it when an order is placed ---

const COD_NAME = /cash\s*on\s*delivery|\bcod\b|ক্যাশ\s*অন\s*ডেলিভারি/i

/** Whether the method counts as cash on delivery under this policy */
export const isCodMethod = (policy: Pick<CodPolicy, 'codMethodIds'>, method: Pick<PaymentMethod, 'id' | 'provider' | 'name'>) =>
  method.provider === 'manual' &&
  (policy.codMethodIds.length ? policy.codMethodIds.includes(method.id) : COD_NAME.test(method.name))

export type ApplyCodInput = {
  shopId: string
  orderId: string
  method: Pick<PaymentMethod, 'id' | 'provider' | 'name'>
  totalCents: number
  shippingCents: number
  phone: string | null
  customerId: string | null
}

/**
 * Call inside the transaction that places the order, right after the order row exists. Not a COD order (or no
 * policy saved): returns null and records nothing. Blocked: throws COD_NOT_ALLOWED so the transaction rolls back
 * and the buyer is told to pay online. Otherwise records the decision (flags, advance / COD split) and returns it.
 */
export async function applyCodPolicy(tx: Conn, input: ApplyCodInput) {
  const policy = await getPolicy(input.shopId, tx)
  if (!policy.saved || !isCodMethod(policy, input.method)) return null

  const phone = normalizeBdPhone(input.phone)
  const match = [
    ...(phone ? [inArray(orders.phone, phoneVariants(phone))] : []),
    ...(input.customerId ? [eq(orders.customerId, input.customerId)] : []),
  ]
  const [earlier] = match.length
    ? await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(orders)
        .where(and(eq(orders.shopId, input.shopId), ne(orders.id, input.orderId), or(...match)))
    : [{ n: 0 }]
  const assessment = assessCod(policy, {
    totalCents: input.totalCents,
    shippingCents: input.shippingCents,
    phone: input.phone,
    firstOrder: (earlier?.n ?? 0) === 0,
  })
  if (assessment.decision === 'blocked') throw new PaymentError('COD_NOT_ALLOWED', assessment.reason!)

  let advanceMethodId: string | null = null
  if (assessment.decision === 'advance') {
    advanceMethodId = await advanceMethod(tx, input.shopId, policy.advanceMethodId)
    // No online method to take the advance with: the order still goes through as COD, flagged for staff
    if (!advanceMethodId) {
      assessment.flags.push('advance_unavailable')
      assessment.decision = 'cod'
      assessment.codCents += assessment.advanceCents
      assessment.advanceCents = 0
    }
  }
  const [row] = await tx
    .insert(orderRiskAssessments)
    .values({
      orderId: input.orderId,
      shopId: input.shopId,
      flags: assessment.flags,
      decision: assessment.decision,
      advanceCents: assessment.advanceCents,
      codCents: assessment.codCents,
      advanceMethodId,
      phone: assessment.phone,
    })
    .onConflictDoNothing()
    .returning()
  return row ?? (await riskOf(input.shopId, input.orderId, tx))
}

// The method chosen in the policy when it can take payments, else the first active, ready payments-app method
async function advanceMethod(tx: Conn, shopId: string, preferred: string | null) {
  const methods = await tx
    .select({ id: paymentMethods.id })
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.shopId, shopId),
        eq(paymentMethods.provider, 'app'),
        eq(paymentMethods.active, true),
        eq(paymentMethods.ready, true),
      ),
    )
    .orderBy(asc(paymentMethods.position))
  if (preferred && methods.some((m) => m.id === preferred)) return preferred
  return methods[0]?.id ?? null
}
