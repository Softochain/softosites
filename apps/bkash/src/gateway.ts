// bKash Tokenized Checkout (v2, "without agreement"): grant token → create payment → buyer pays on bkashURL →
// bKash redirects to callbackURL?paymentID&status&signature → we EXECUTE the payment server-side (the redirect is
// never proof) → transactionStatus "Completed" with trxId and amount. Query payment answers when execute already ran
// or the buyer never came back (reconciliation).
//
// Official docs (developer.bka.sh, read 2026-12-23): grant-token, create-payment-3, execute-payment-4, query-payment,
// refund, refund-status, error-codes. See docs/softochain/BD-PAYMENTS.md.
import {
  fetchJson,
  fromDecimal,
  GatewayError,
  toDecimal,
  type GatewayAdapter,
  type GatewayContext,
  type Verdict,
} from '@shopnex/bd-payments'

export const SANDBOX_BASE = 'https://tokenized.sandbox.bka.sh/v2/tokenized-checkout'

type Token = { idToken: string; refreshToken: string; expiresAt: number }
type BkashError = { internalCode?: string; externalCode?: string; errorMessageEn?: string; statusCode?: string; statusMessage?: string }

const base = (ctx: GatewayContext) => {
  if (ctx.mode === 'sandbox') return ctx.creds.baseUrl?.replace(/\/$/, '') || SANDBOX_BASE
  // The live URL is given by bKash at onboarding (not published)
  const live = ctx.creds.baseUrl?.replace(/\/$/, '')
  if (!live) throw new GatewayError('Enter the live API base URL bKash gave you')
  if (!live.startsWith('https://')) throw new GatewayError('The bKash API URL must be https')
  return live
}

/** A bKash answer that carries an error (v2 sends internalCode/errorMessageEn; grant/refresh send statusCode) */
function failure(body: BkashError): string | null {
  if (body.internalCode || body.externalCode || body.errorMessageEn)
    return `${body.errorMessageEn ?? body.internalCode} (${body.externalCode ?? body.internalCode ?? '?'})`
  if (body.statusCode && body.statusCode !== '0000') return `${body.statusMessage ?? 'error'} (${body.statusCode})`
  return null
}

async function call<T>(ctx: GatewayContext, path: string, body: unknown, headers: Record<string, string>) {
  const res = await fetchJson<T & BkashError>(ctx.fetch, `${base(ctx)}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const problem = failure(res)
  if (problem) throw new GatewayError(`bKash: ${problem}`, res.internalCode ?? res.externalCode ?? res.statusCode)
  return res as T
}

/**
 * The id_token, kept for its hour. bKash limits grant-token to 2 calls an hour per app (more blocks it for an hour),
 * so it is cached per shop and renewed with the refresh token.
 */
async function token(ctx: GatewayContext, fresh = false): Promise<string> {
  const cached = ctx.cache.get('token') as Token | undefined
  const now = Date.now()
  if (!fresh && cached && cached.expiresAt > now + 60_000) return cached.idToken
  const auth = { username: ctx.creds.username!, password: ctx.creds.password! }
  const keys = { app_key: ctx.creds.appKey, app_secret: ctx.creds.appSecret }
  type Grant = { id_token: string; refresh_token: string; expires_in: number }
  let got: Grant | null = null
  if (cached?.refreshToken) {
    got = await call<Grant>(ctx, 'auth/refresh-token', { ...keys, refresh_token: cached.refreshToken }, auth).catch(() => null)
  }
  got ??= await call<Grant>(ctx, 'auth/grant-token', keys, auth)
  if (!got.id_token) throw new GatewayError('bKash did not return a token')
  ctx.cache.set('token', {
    idToken: got.id_token,
    refreshToken: got.refresh_token,
    expiresAt: now + (Number(got.expires_in) || 3600) * 1000,
  } satisfies Token)
  return got.id_token
}

async function api<T>(ctx: GatewayContext, path: string, body: unknown): Promise<T> {
  const headers = async (fresh = false) => ({ authorization: await token(ctx, fresh), 'x-app-key': ctx.creds.appKey! })
  try {
    return await call<T>(ctx, path, body, await headers())
  } catch (error) {
    // An expired / revoked token: one retry with a new one
    if (error instanceof GatewayError && /token/i.test(error.message)) return call<T>(ctx, path, body, await headers(true))
    throw error
  }
}

type Payment = {
  paymentId?: string
  paymentID?: string
  trxId?: string
  transactionStatus?: string
  amount?: string
  currency?: string
  merchantInvoiceNumber?: string
  merchantInvoice?: string
}

/** What a bKash payment's state means. Only "Completed" with a trxId is money. */
export function verdictOf(p: Payment, invoice: string): Verdict {
  const status = p.transactionStatus ?? ''
  const inv = p.merchantInvoiceNumber ?? p.merchantInvoice
  if (inv && inv !== invoice) return { status: 'failed', reason: 'bKash payment belongs to another invoice' }
  if (status === 'Completed') {
    const cents = fromDecimal(p.amount)
    if (cents === null || !p.trxId) return { status: 'pending', reason: 'bKash answered without an amount or trxId' }
    return {
      status: 'paid',
      amountCents: cents,
      currency: (p.currency ?? 'BDT').toUpperCase(),
      externalId: p.trxId,
      refundData: { paymentId: p.paymentId ?? p.paymentID ?? '', trxId: p.trxId },
    }
  }
  if (status === 'Initiated' || status === 'Pending Authorized' || status === '') return { status: 'pending', reason: status }
  return { status: 'failed', reason: `bKash payment ${status.toLowerCase()}` }
}

export const bkashGateway: GatewayAdapter = {
  id: 'bkash',
  name: 'bKash',
  gateway: 'bkash',
  description: 'Pay with bKash (Tokenized Checkout).',
  currencies: ['BDT'],
  keysHelp:
    'From your bKash merchant onboarding (PGW): username, password, app key and app secret. Sandbox keys come from developer.bka.sh; for live, also enter the production API base URL bKash gives you. Secrets are stored encrypted in your shop.',
  fields: [
    { name: 'username', label: 'Username' },
    { name: 'password', label: 'Password', secret: true },
    { name: 'appKey', label: 'App key' },
    { name: 'appSecret', label: 'App secret', secret: true },
    {
      name: 'baseUrl',
      label: 'API base URL',
      optional: true,
      placeholder: SANDBOX_BASE,
      help: 'Leave empty for sandbox. Live: the Tokenized Checkout v2 base URL from bKash.',
    },
  ],

  async test(ctx) {
    ctx.cache.delete('token')
    await token(ctx, true)
    return 'bKash issued a token for these keys.'
  },

  async create(ctx, input) {
    const res = await api<Payment & { bkashURL?: string }>(ctx, 'payment/create', {
      payerReference: input.customer.phone?.replace(/\D/g, '').slice(-11) || String(input.orderNumber),
      callbackURL: input.callbackUrl,
      amount: toDecimal(input.amountCents),
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: input.ref,
    })
    const paymentId = res.paymentId ?? res.paymentID
    if (!res.bkashURL || !paymentId) throw new GatewayError('bKash did not return a payment page')
    return { redirectUrl: res.bkashURL, gatewayId: paymentId }
  },

  async confirm(ctx, record, { params, source }) {
    const paymentId = record.gatewayId
    if (!paymentId) return { status: 'failed', reason: 'No bKash payment was created' }
    // The callback's paymentID must be ours; its status only tells us whether to execute
    const said = params.paymentID ?? params.paymentId
    if (source === 'callback' && said && said !== paymentId) return { status: 'pending', reason: 'callback for another payment' }
    if (source === 'callback' && (params.status === 'cancel' || params.status === 'failure')) {
      // Still asked: a "failure" redirect is not trusted either way
      const q = await api<Payment>(ctx, 'query/payment', { paymentId })
      const v = verdictOf(q, record.ref)
      return v.status === 'pending' ? { status: 'failed', reason: `bKash payment ${params.status === 'cancel' ? 'cancelled' : 'failed'}` } : v
    }
    if (source === 'callback' && params.status === 'success') {
      try {
        return verdictOf(await api<Payment>(ctx, 'payment/execute', { paymentId }), record.ref)
      } catch (error) {
        // Already executed (a second callback, or the IPN raced it): the query says how it ended
        if (!(error instanceof GatewayError)) throw error
      }
    }
    return verdictOf(await api<Payment>(ctx, 'query/payment', { paymentId }), record.ref)
  },

  async refund(ctx, record, input) {
    const { paymentId, trxId } = record.refundData ?? {}
    if (!paymentId || !trxId) throw new GatewayError('This bKash payment has no transaction to refund')
    const res = await api<{ refundTrxId?: string; refundTransactionStatus?: string }>(ctx, 'refund/payment/transaction', {
      paymentId,
      trxId,
      refundAmount: toDecimal(input.amountCents),
      sku: input.refundId.slice(0, 32),
      reason: input.reason.slice(0, 255),
    })
    if (res.refundTransactionStatus === 'Completed' && res.refundTrxId) return { status: 'done', externalId: res.refundTrxId }
    return { status: 'pending', externalId: res.refundTrxId }
  },
}
