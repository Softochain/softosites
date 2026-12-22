// Customer accounts: sign in to a shop's storefront with a code emailed to the customer. Proving the mailbox is what
// links the login to the shop's customer record, so guests who ordered before get their orders back. The session token is
// opaque to the storefront, which keeps it in a cookie and sends it back with each request.
//
// Customers are not Better Auth users (GHSA-w9q2-8c32-gmhm): staff and customers used to share its user table, so a code
// issued by one shop (whose SMTP the owner controls) signed in as the same address anywhere, staff included. Here a code
// and a session belong to one shop, and neither is a staff session.
import { createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm'
import { takeRate } from '@shopnex/auth'
import { type Conn } from '@shopnex/db'
import { shopnexSecret } from '@shopnex/db/secrets'
import * as customers from './customers'
import {
  type Customer,
  type CustomerAddress,
  customerLoginCodes,
  customerSessions,
  customerTokens,
  customers as customersTable,
} from './customers.schema'

export const LOGIN_CODE_LENGTH = 6
/** Seconds a code works; the email says so (LOGIN_CODE_MINUTES in @shopnex/email) */
export const LOGIN_CODE_TTL_S = 10 * 60
/** Wrong guesses a code takes before it is spent */
export const LOGIN_CODE_ATTEMPTS = 5
const SESSION_TTL_MS = 7 * 24 * 60 * 60_000

// INVALID_PHONE and SMS_OFF: SoftoChain phone sign-in (phone-login.ts)
export type AccountErrorCode =
  | 'INVALID_EMAIL'
  | 'TOO_MANY_REQUESTS'
  | 'INVALID_CODE'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_TOKEN'
  | 'WEAK_PASSWORD'
  | 'INVALID_ADDRESS'
  | 'NOT_FOUND'
  | 'INVALID_PHONE'
  | 'SMS_OFF'

export class AccountError extends Error {
  constructor(
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AccountError'
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const normalize = (email: string) => email.trim().toLowerCase()

// Limits on emailed sign-in codes, counted in the database (takeRate): every server process shares them and a restart
// doesn't clear them. Each is a fixed window of 15 minutes. They stop a page from mailing one person over and over, one
// visitor from mailing many people, a script from draining the shop's SMTP quota, and guessing a code by asking for new
// ones. Keys carry the shop; the address and the email are hashed before they are stored. `ip` is the visitor's address
// (null when there is none worth trusting: only the other limits apply).
const WINDOW_MS = 15 * 60_000
const SEND_PER_EMAIL = 4
const SEND_PER_IP = 20
const SEND_PER_SHOP = 200
const CHECK_PER_EMAIL = 10
const CHECK_PER_IP = 30

interface Visitor {
  ip?: string | null
}

/** Counts one use of each limit in order and stops at the first one that is used up: the seconds to wait, or null */
async function overLimit(limits: [key: string, max: number][]) {
  for (const [key, max] of limits) {
    const waitS = await takeRate(key, max, WINDOW_MS)
    if (waitS !== null) return waitS
  }
  return null
}

// Hashes are keyed with the instance secret and name what they protect, so a code hash can't be replayed as a token hash
const digest = (purpose: string, value: string) =>
  createHmac('sha256', shopnexSecret()).update(`${purpose}:${value}`).digest('hex')
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const codeHash = (shopId: string, email: string, code: string) =>
  digest('customer-code', `${shopId}\n${email}\n${code}`)
const tokenHash = (token: string) => digest('customer-token', token)

/** Delivers a sign-in code to an address (the storefront route passes email's sendLoginCode: customers sits below email) */
export type SendLoginCode = (to: string, code: string) => Promise<void>

/**
 * Sends a sign-in code through `send`. Says nothing about whether the address has an account (a new customer gets one on
 * sign-in). What `send` throws (EMAIL_OFF when the shop can't send email) is rethrown as it is.
 */
export async function requestLoginCode(
  shopId: string,
  rawEmail: string,
  send: SendLoginCode,
  conn: Conn,
  visitor: Visitor = {},
) {
  const email = normalize(rawEmail)
  if (!EMAIL.test(email) || email.length > 254) throw new AccountError('INVALID_EMAIL', 'Enter a valid email address')
  const wait = await overLimit([
    [`login-code:email:${shopId}:${email}`, SEND_PER_EMAIL],
    ...(visitor.ip ? [[`login-code:ip:${shopId}:${visitor.ip}`, SEND_PER_IP] as [string, number]] : []),
    [`login-code:shop:${shopId}`, SEND_PER_SHOP],
  ])
  if (wait !== null) {
    throw new AccountError('TOO_MANY_REQUESTS', 'Too many codes requested. Wait a few minutes and try again.')
  }
  const code = randomInt(0, 10 ** LOGIN_CODE_LENGTH)
    .toString()
    .padStart(LOGIN_CODE_LENGTH, '0')
  const values = {
    codeHash: codeHash(shopId, email, code),
    attempts: 0,
    expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_S * 1000),
    createdAt: new Date(),
  }
  // One code per shop and address: asking again replaces it (and gives five new guesses)
  await conn
    .insert(customerLoginCodes)
    .values({ shopId, email, ...values })
    .onConflictDoUpdate({ target: [customerLoginCodes.shopId, customerLoginCodes.email], set: values })
  try {
    await send(email, code)
  } catch (error) {
    // Nothing was delivered, so nothing should be left to guess
    await conn
      .delete(customerLoginCodes)
      .where(and(eq(customerLoginCodes.shopId, shopId), eq(customerLoginCodes.email, email)))
    throw error
  }
}

/** The customer's record in this shop, created when this is the first time the address is seen */
async function findOrCreateCustomer(
  shopId: string,
  email: string,
  conn: Conn,
): Promise<{ customer: Customer; created: boolean }> {
  const existing = await customers.getByEmail(shopId, email, conn)
  if (existing) return { customer: existing, created: false }
  const created = await customers.create(shopId, { email }, conn)
  // Lost a race with checkout creating the same customer: take that one
  return created ? { customer: created, created: true } : findOrCreateCustomer(shopId, email, conn)
}

async function startSession(shopId: string, customerId: string, conn: Conn) {
  const token = randomBytes(32).toString('base64url')
  await conn.insert(customerSessions).values({
    shopId,
    customerId,
    tokenHash: tokenHash(token),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  })
  return token
}

/** Sets emailVerifiedAt the first time the mailbox is proven; returns the customer as it is now */
async function markVerified(customer: Customer, conn: Conn) {
  if (customer.emailVerifiedAt) return customer
  const [row] = await conn
    .update(customersTable)
    .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
    .where(eq(customersTable.id, customer.id))
    .returning()
  return row ?? customer
}

/** Checks the code and starts a session. `token` is what the storefront sends back as the customer token. */
export async function verifyLoginCode(
  shopId: string,
  rawEmail: string,
  code: string,
  conn: Conn,
  visitor: Visitor = {},
) {
  const email = normalize(rawEmail)
  // Every attempt counts, right or wrong: each new code gives five more guesses, so this caps guessing as well
  if (EMAIL.test(email)) {
    const wait = await overLimit([
      [`login-check:email:${shopId}:${email}`, CHECK_PER_EMAIL],
      ...(visitor.ip ? [[`login-check:ip:${shopId}:${visitor.ip}`, CHECK_PER_IP] as [string, number]] : []),
    ])
    if (wait !== null)
      throw new AccountError('TOO_MANY_REQUESTS', 'Too many attempts. Wait a few minutes and try again.')
  }
  const invalid = () => new AccountError('INVALID_CODE', 'That code is wrong or has expired')
  if (!EMAIL.test(email)) throw invalid()

  const where = and(eq(customerLoginCodes.shopId, shopId), eq(customerLoginCodes.email, email))
  // Takes a guess before looking at the code, in one statement, so parallel guesses can't exceed the allowance
  const [row] = await conn
    .update(customerLoginCodes)
    .set({ attempts: sql`${customerLoginCodes.attempts} + 1` })
    .where(and(where, gt(customerLoginCodes.expiresAt, new Date())))
    .returning()
  if (!row || row.attempts > LOGIN_CODE_ATTEMPTS) {
    if (row) await conn.delete(customerLoginCodes).where(eq(customerLoginCodes.id, row.id))
    throw invalid()
  }
  if (!sameHash(row.codeHash, codeHash(shopId, email, code.trim()))) throw invalid()
  // A code works once: whoever deletes the row first gets the session
  const [spent] = await conn.delete(customerLoginCodes).where(eq(customerLoginCodes.id, row.id)).returning()
  if (!spent) throw invalid()

  const found = await findOrCreateCustomer(shopId, email, conn)
  // The code proved the mailbox
  const customer = await markVerified(found.customer, conn)
  const token = await startSession(shopId, customer.id, conn)
  return { token, customer, created: found.created }
}

/** The signed-in customer of this shop, or null (no token, expired, or the session belongs to another shop) */
export async function fromToken(shopId: string, token: string | null | undefined, conn: Conn) {
  if (!token) return null
  const [row] = await conn
    .select({ customer: customersTable })
    .from(customerSessions)
    .innerJoin(customersTable, eq(customersTable.id, customerSessions.customerId))
    .where(
      and(
        eq(customerSessions.tokenHash, tokenHash(token)),
        eq(customerSessions.shopId, shopId),
        gt(customerSessions.expiresAt, new Date()),
      ),
    )
  return row?.customer ?? null
}

export async function signOut(token: string, conn: Conn) {
  await conn.delete(customerSessions).where(eq(customerSessions.tokenHash, tokenHash(token)))
}

export async function updateProfile(
  shopId: string,
  customerId: string,
  patch: { name?: string; phone?: string | null },
  conn: Conn,
) {
  return customers.update(shopId, customerId, patch, conn)
}

// ---------------------------------------------------------------------------------------------------------------------
// Password accounts, the Shopify way: register with a password, confirm the address from an emailed link, sign in with
// the password from then on, and reset it from an emailed link when it is forgotten. Sign-in codes keep working.
//
// Nothing here says whether an address has an account: register and "forgot password" answer the same either way, and
// the email goes out in the background so the response time says nothing either. A wrong address and a wrong password
// are the same error. Links are random 32-byte tokens stored hashed, single-use and expiring; a reset ends every session.
// ---------------------------------------------------------------------------------------------------------------------

export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 200
/** Minutes a reset link works (the email says so: RESET_MINUTES in @shopnex/email) */
export const RESET_TTL_MIN = 60
/** Hours a verification link works (VERIFY_HOURS in @shopnex/email) */
export const VERIFY_TTL_H = 48
export const MAX_ADDRESSES = 10

const LINK_SEND_PER_EMAIL = 3
const LOGIN_PER_EMAIL = 10
const LOGIN_PER_IP = 30

/** What the account emails need; the storefront router passes @shopnex/email's senders (customers sits below email) */
export interface AccountMailer {
  verify(to: string, token: string, customer: Customer): Promise<void>
  reset(to: string, token: string, customer: Customer): Promise<void>
  /** Queued, never throws */
  welcome(customer: Customer): Promise<void>
}

// scrypt with N=2^15 (~32 MiB): slow enough to make stolen hashes expensive, fast enough for a sign-in
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 32 }
const scryptAsync = (password: string, salt: Buffer, n: number, r: number, p: number, keylen: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, keylen, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen)
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function checkPassword(password: string, stored: string) {
  const [kind, n, r, p, salt, hash] = stored.split('$')
  if (kind !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64url')
  const key = await scryptAsync(password, Buffer.from(salt, 'base64url'), Number(n), Number(r), Number(p), expected.length)
  return key.length === expected.length && timingSafeEqual(key, expected)
}

// Compared against when the address has no password, so an unknown address takes as long as a wrong password
let dummyHash: Promise<string> | undefined
const dummy = () => (dummyHash ??= hashPassword(randomBytes(16).toString('hex')))

function checkNewPassword(password: string) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
    throw new AccountError('WEAK_PASSWORD', `Use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters for the password`)
}

function validEmail(raw: string) {
  const email = normalize(raw)
  if (!EMAIL.test(email) || email.length > 254) throw new AccountError('INVALID_EMAIL', 'Enter a valid email address')
  return email
}

const linkHash = (token: string) => digest('customer-link', token)

/** A new single-use link for the customer; earlier unused links of the same purpose stop working */
async function issueLink(
  shopId: string,
  customerId: string,
  purpose: 'verify' | 'reset',
  ttlMs: number,
  conn: Conn,
  passwordHash: string | null = null,
) {
  const token = randomBytes(32).toString('base64url')
  await conn
    .update(customerTokens)
    .set({ usedAt: new Date() })
    .where(
      and(eq(customerTokens.customerId, customerId), eq(customerTokens.purpose, purpose), isNull(customerTokens.usedAt)),
    )
  await conn.insert(customerTokens).values({
    shopId,
    customerId,
    purpose,
    tokenHash: linkHash(token),
    passwordHash,
    expiresAt: new Date(Date.now() + ttlMs),
  })
  return token
}

/** Spends a link: only the first caller gets the row back, and only while it is unexpired and for this shop */
async function spendLink(shopId: string, token: string, purpose: 'verify' | 'reset', conn: Conn) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null
  const [row] = await conn
    .update(customerTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(customerTokens.tokenHash, linkHash(token)),
        eq(customerTokens.shopId, shopId),
        eq(customerTokens.purpose, purpose),
        isNull(customerTokens.usedAt),
        gt(customerTokens.expiresAt, new Date()),
      ),
    )
    .returning()
  return row ?? null
}

/** Runs an email send without waiting for it, so how long a request takes never shows whether mail went out */
function inBackground(task: () => Promise<void>) {
  void task().catch((error) => console.warn('[customers] account email failed:', (error as Error).message))
}

/**
 * Registers with a password. Always answers the same way. A new address gets a verification link, and the password is
 * only set on the account when that link is opened. An address that already has a password gets a reset link instead,
 * so the owner learns someone tried, and nobody learns the account exists.
 */
export async function register(
  shopId: string,
  input: { email: string; password: string; name?: string | null },
  mailer: AccountMailer,
  conn: Conn,
  visitor: Visitor = {},
) {
  const email = validEmail(input.email)
  checkNewPassword(input.password)
  const wait = await overLimit([
    [`account-link:email:${shopId}:${email}`, LINK_SEND_PER_EMAIL],
    ...(visitor.ip ? [[`account-link:ip:${shopId}:${visitor.ip}`, SEND_PER_IP] as [string, number]] : []),
    [`account-link:shop:${shopId}`, SEND_PER_SHOP],
  ])
  if (wait !== null) throw new AccountError('TOO_MANY_REQUESTS', 'Too many requests. Wait a few minutes and try again.')

  const pending = await hashPassword(input.password)
  const { customer } = await findOrCreateCustomer(shopId, email, conn)
  if (customer.passwordHash) {
    const token = await issueLink(shopId, customer.id, 'reset', RESET_TTL_MIN * 60_000, conn)
    inBackground(() => mailer.reset(email, token, customer))
  } else {
    const name = input.name?.trim().slice(0, 120)
    if (name && !customer.name) await customers.update(shopId, customer.id, { name }, conn)
    const token = await issueLink(shopId, customer.id, 'verify', VERIFY_TTL_H * 3_600_000, conn, pending)
    inBackground(() => mailer.verify(email, token, customer))
  }
  return { ok: true as const }
}

/** Opens a verification link: sets the password chosen at registration, marks the address verified and signs in */
export async function verifyEmail(shopId: string, token: string, mailer: Pick<AccountMailer, 'welcome'>, conn: Conn) {
  const link = await spendLink(shopId, token, 'verify', conn)
  if (!link) throw new AccountError('INVALID_TOKEN', 'This link has expired or was already used')
  const [before] = await conn.select().from(customersTable).where(eq(customersTable.id, link.customerId))
  if (!before) throw new AccountError('INVALID_TOKEN', 'This link has expired or was already used')
  const [customer] = await conn
    .update(customersTable)
    .set({
      // A password set meanwhile (a reset) wins over the older one from registration
      ...(link.passwordHash && !before.passwordHash ? { passwordHash: link.passwordHash } : {}),
      emailVerifiedAt: before.emailVerifiedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(eq(customersTable.id, link.customerId))
    .returning()
  const sessionToken = await startSession(shopId, customer!.id, conn)
  if (!before.emailVerifiedAt) await mailer.welcome(customer!)
  return { token: sessionToken, customer: customer! }
}

/** Signs in with email and password. A wrong address, a wrong password and an account without one look the same. */
export async function login(shopId: string, rawEmail: string, password: string, conn: Conn, visitor: Visitor = {}) {
  const email = normalize(rawEmail)
  const wait = await overLimit([
    [`login-password:email:${shopId}:${email}`, LOGIN_PER_EMAIL],
    ...(visitor.ip ? [[`login-password:ip:${shopId}:${visitor.ip}`, LOGIN_PER_IP] as [string, number]] : []),
  ])
  if (wait !== null) throw new AccountError('TOO_MANY_REQUESTS', 'Too many attempts. Wait a few minutes and try again.')
  const invalid = () => new AccountError('INVALID_CREDENTIALS', 'Wrong email or password')
  const customer = EMAIL.test(email) ? await customers.getByEmail(shopId, email, conn) : null
  const stored = customer?.passwordHash ?? (await dummy())
  const ok = typeof password === 'string' && password.length <= PASSWORD_MAX && (await checkPassword(password, stored))
  if (!customer?.passwordHash || !ok) throw invalid()
  const token = await startSession(shopId, customer.id, conn)
  return { token, customer }
}

/** "Forgot password": always the same answer; a link goes out only when the address is a customer of this shop */
export async function requestPasswordReset(
  shopId: string,
  rawEmail: string,
  mailer: Pick<AccountMailer, 'reset'>,
  conn: Conn,
  visitor: Visitor = {},
) {
  const email = validEmail(rawEmail)
  const wait = await overLimit([
    [`account-link:email:${shopId}:${email}`, LINK_SEND_PER_EMAIL],
    ...(visitor.ip ? [[`account-link:ip:${shopId}:${visitor.ip}`, SEND_PER_IP] as [string, number]] : []),
    [`account-link:shop:${shopId}`, SEND_PER_SHOP],
  ])
  if (wait !== null) throw new AccountError('TOO_MANY_REQUESTS', 'Too many requests. Wait a few minutes and try again.')
  const customer = await customers.getByEmail(shopId, email, conn)
  if (customer) {
    const token = await issueLink(shopId, customer.id, 'reset', RESET_TTL_MIN * 60_000, conn)
    inBackground(() => mailer.reset(email, token, customer))
  }
  return { ok: true as const }
}

/** Sets a new password from a reset link: signs out every device, spends every other open link, and signs in here */
export async function resetPassword(shopId: string, token: string, password: string, conn: Conn) {
  checkNewPassword(password)
  const link = await spendLink(shopId, token, 'reset', conn)
  if (!link) throw new AccountError('INVALID_TOKEN', 'This link has expired or was already used')
  const passwordHash = await hashPassword(password)
  const [customer] = await conn
    .update(customersTable)
    .set({
      passwordHash,
      // Opening the emailed link proved the mailbox
      emailVerifiedAt: sql`coalesce(${customersTable.emailVerifiedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(eq(customersTable.id, link.customerId))
    .returning()
  await conn.delete(customerSessions).where(eq(customerSessions.customerId, link.customerId))
  await conn
    .update(customerTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(customerTokens.customerId, link.customerId),
        isNull(customerTokens.usedAt),
        ne(customerTokens.id, link.id),
      ),
    )
  const sessionToken = await startSession(shopId, link.customerId, conn)
  return { token: sessionToken, customer: customer! }
}

/** Changes the password of a signed-in customer who knows the current one (or has none yet) */
export async function changePassword(
  shopId: string,
  customer: Customer,
  input: { current?: string | null; password: string },
  conn: Conn,
) {
  checkNewPassword(input.password)
  if (customer.passwordHash && !(await checkPassword(input.current ?? '', customer.passwordHash)))
    throw new AccountError('INVALID_CREDENTIALS', 'The current password is wrong')
  const [row] = await conn
    .update(customersTable)
    .set({ passwordHash: await hashPassword(input.password), updatedAt: new Date() })
    .where(and(eq(customersTable.id, customer.id), eq(customersTable.shopId, shopId)))
    .returning()
  return row!
}

// ---------------------------------------------------------------------------------------------------------------------
// Saved addresses. The first one is the default.
// ---------------------------------------------------------------------------------------------------------------------

export type AddressInput = Omit<CustomerAddress, 'id'>

const text = (value: unknown, max: number) => {
  if (value === null || value === undefined) return null
  const s = String(value).trim().slice(0, max)
  return s === '' ? null : s
}

function cleanAddress(input: AddressInput, id: string): CustomerAddress {
  const address1 = text(input.address1, 200)
  const city = text(input.city, 100)
  const countryCode = text(input.countryCode, 2)?.toUpperCase()
  if (!address1 || !city || !countryCode || !/^[A-Z]{2}$/.test(countryCode))
    throw new AccountError('INVALID_ADDRESS', 'An address needs a street, a city and a country')
  return {
    id,
    firstName: text(input.firstName, 100),
    lastName: text(input.lastName, 100),
    company: text(input.company, 100),
    address1,
    address2: text(input.address2, 200),
    city,
    province: text(input.province, 100),
    zip: text(input.zip, 20),
    countryCode,
    phone: text(input.phone, 30),
  }
}

async function saveAddresses(shopId: string, customerId: string, addresses: CustomerAddress[], conn: Conn) {
  const [row] = await conn
    .update(customersTable)
    .set({ addresses, updatedAt: new Date() })
    .where(and(eq(customersTable.id, customerId), eq(customersTable.shopId, shopId)))
    .returning({ addresses: customersTable.addresses })
  return row?.addresses ?? []
}

export async function addAddress(
  shopId: string,
  customer: Customer,
  input: AddressInput & { isDefault?: boolean },
  conn: Conn,
) {
  if (customer.addresses.length >= MAX_ADDRESSES)
    throw new AccountError('INVALID_ADDRESS', `You can save up to ${MAX_ADDRESSES} addresses`)
  const address = cleanAddress(input, randomUUID())
  const list = input.isDefault ? [address, ...customer.addresses] : [...customer.addresses, address]
  return saveAddresses(shopId, customer.id, list, conn)
}

export async function updateAddress(
  shopId: string,
  customer: Customer,
  id: string,
  input: AddressInput & { isDefault?: boolean },
  conn: Conn,
) {
  const index = customer.addresses.findIndex((a) => a.id === id)
  if (index < 0) throw new AccountError('NOT_FOUND', 'Address not found')
  const address = cleanAddress(input, id)
  const rest = customer.addresses.filter((a) => a.id !== id)
  const list = input.isDefault
    ? [address, ...rest]
    : customer.addresses.map((a) => (a.id === id ? address : a))
  return saveAddresses(shopId, customer.id, list, conn)
}

export async function removeAddress(shopId: string, customer: Customer, id: string, conn: Conn) {
  if (!customer.addresses.some((a) => a.id === id)) throw new AccountError('NOT_FOUND', 'Address not found')
  return saveAddresses(
    shopId,
    customer.id,
    customer.addresses.filter((a) => a.id !== id),
    conn,
  )
}
