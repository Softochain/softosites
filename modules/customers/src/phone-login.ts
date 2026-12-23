// SoftoChain: sign in with a code texted to a Bangladeshi mobile number, for buyers who have no email. It mirrors the
// emailed code in accounts.ts (same limits, same one-use code, same session) and stores its code in the same table, keyed
// by the phone's placeholder address (p01XXXXXXXXX@phone.invalid), so no new table is needed and an email can never
// collide with a phone. The customer is matched by phone (findOrCreateByPhone), so guests who ordered by phone get their
// orders back.
//
// Texting is pluggable and off: nothing is sent until a process calls setOtpSender with a gateway adapter (SSL Wireless,
// BulkSMSBD, Alpha SMS, …). Until then requestPhoneCode refuses with SMS_OFF and the storefront hides the option.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, sql } from 'drizzle-orm'
import { takeRate } from '@shopnex/auth'
import { type Conn } from '@shopnex/db'
import { shopnexSecret } from '@shopnex/db/secrets'
import { AccountError, LOGIN_CODE_ATTEMPTS, LOGIN_CODE_LENGTH, LOGIN_CODE_TTL_S } from './accounts'
import { findOrCreateByPhone } from './customers'
import { customerLoginCodes, customerSessions } from './customers.schema'
import { bdMobile, bdMobileE164, placeholderEmail } from './phone'

export interface OtpMessage {
  shopId: string
  /** E.164, e.g. +8801712345678 */
  to: string
  code: string
  /** Minutes the code works, for the text */
  minutes: number
}

/** What an SMS gateway adapter implements. `send` throws when the gateway refuses; the code is then dropped. */
export interface OtpSender {
  readonly name: string
  send(message: OtpMessage): Promise<void>
}

let sender: OtpSender | null = null

/** Plugs an SMS gateway in (null takes it out). Until one is set, phone sign-in is off. */
export function setOtpSender(next: OtpSender | null) {
  sender = next
}

/** Phone sign-in is offered only when a gateway is plugged in */
export const phoneLoginEnabled = () => sender !== null

const WINDOW_MS = 15 * 60_000
// SMS costs money per message, so the limits are tighter than email's
const SEND_PER_PHONE = 3
const SEND_PER_IP = 10
const SEND_PER_SHOP = 100
const CHECK_PER_PHONE = 10
const CHECK_PER_IP = 30

async function overLimit(limits: [key: string, max: number][]) {
  for (const [key, max] of limits) {
    const waitS = await takeRate(key, max, WINDOW_MS)
    if (waitS !== null) return waitS
  }
  return null
}

const digest = (purpose: string, value: string) =>
  createHmac('sha256', shopnexSecret()).update(`${purpose}:${value}`).digest('hex')
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
// Its own purpose: an emailed code's hash can't be replayed here, nor this one there
const codeHash = (shopId: string, phone: string, code: string) => digest('customer-sms-code', `${shopId}\n${phone}\n${code}`)
// Must stay the same as accounts.ts tokenHash: fromToken reads these sessions
const tokenHash = (token: string) => digest('customer-token', token)

const invalidPhone = () => new AccountError('INVALID_PHONE', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)')

/** Texts a sign-in code. Says nothing about whether the number has an account (signing in makes one). */
export async function requestPhoneCode(shopId: string, rawPhone: string, conn: Conn, visitor: { ip?: string | null } = {}) {
  const phone = bdMobile(rawPhone)
  if (!phone) throw invalidPhone()
  const gateway = sender
  if (!gateway) throw new AccountError('SMS_OFF', 'Sign-in by SMS is not available in this shop')
  const wait = await overLimit([
    [`sms-code:phone:${shopId}:${phone}`, SEND_PER_PHONE],
    ...(visitor.ip ? [[`sms-code:ip:${shopId}:${visitor.ip}`, SEND_PER_IP] as [string, number]] : []),
    [`sms-code:shop:${shopId}`, SEND_PER_SHOP],
  ])
  if (wait !== null) throw new AccountError('TOO_MANY_REQUESTS', 'Too many codes requested. Wait a few minutes and try again.')
  const code = randomInt(0, 10 ** LOGIN_CODE_LENGTH)
    .toString()
    .padStart(LOGIN_CODE_LENGTH, '0')
  const key = placeholderEmail(phone)
  const values = {
    codeHash: codeHash(shopId, phone, code),
    attempts: 0,
    expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_S * 1000),
    createdAt: new Date(),
  }
  await conn
    .insert(customerLoginCodes)
    .values({ shopId, email: key, ...values })
    .onConflictDoUpdate({ target: [customerLoginCodes.shopId, customerLoginCodes.email], set: values })
  try {
    await gateway.send({ shopId, to: bdMobileE164(phone)!, code, minutes: LOGIN_CODE_TTL_S / 60 })
  } catch (error) {
    await conn
      .delete(customerLoginCodes)
      .where(and(eq(customerLoginCodes.shopId, shopId), eq(customerLoginCodes.email, key)))
    throw error
  }
}

/** Checks the texted code and starts a session, as verifyLoginCode does for email */
export async function verifyPhoneCode(
  shopId: string,
  rawPhone: string,
  code: string,
  conn: Conn,
  visitor: { ip?: string | null } = {},
) {
  const phone = bdMobile(rawPhone)
  const invalid = () => new AccountError('INVALID_CODE', 'That code is wrong or has expired')
  if (!phone) throw invalid()
  const wait = await overLimit([
    [`sms-check:phone:${shopId}:${phone}`, CHECK_PER_PHONE],
    ...(visitor.ip ? [[`sms-check:ip:${shopId}:${visitor.ip}`, CHECK_PER_IP] as [string, number]] : []),
  ])
  if (wait !== null) throw new AccountError('TOO_MANY_REQUESTS', 'Too many attempts. Wait a few minutes and try again.')

  const where = and(eq(customerLoginCodes.shopId, shopId), eq(customerLoginCodes.email, placeholderEmail(phone)))
  const [row] = await conn
    .update(customerLoginCodes)
    .set({ attempts: sql`${customerLoginCodes.attempts} + 1` })
    .where(and(where, gt(customerLoginCodes.expiresAt, new Date())))
    .returning()
  if (!row || row.attempts > LOGIN_CODE_ATTEMPTS) {
    if (row) await conn.delete(customerLoginCodes).where(eq(customerLoginCodes.id, row.id))
    throw invalid()
  }
  if (!sameHash(row.codeHash, codeHash(shopId, phone, code.trim()))) throw invalid()
  const [spent] = await conn.delete(customerLoginCodes).where(eq(customerLoginCodes.id, row.id)).returning()
  if (!spent) throw invalid()

  const customer = (await findOrCreateByPhone(shopId, { phone }, conn))!
  const token = randomBytes(32).toString('base64url')
  await conn.insert(customerSessions).values({
    shopId,
    customerId: customer.id,
    tokenHash: tokenHash(token),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
  })
  return { token, customer }
}
