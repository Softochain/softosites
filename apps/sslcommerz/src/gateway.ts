// SSLCommerz (API v4, hosted payment): create session → buyer pays on GatewayPageURL → SSLCommerz POSTs the IPN and
// sends the buyer to success/fail/cancel URL with val_id → we call the Order Validation API with val_id (server to
// server) and only a VALID / VALIDATED answer for our tran_id and amount is money. Without a val_id (fail/cancel,
// reconciliation) the Transaction Query API by tran_id says what happened.
//
// Official docs: developer.sslcommerz.com/doc/v4/ (read through the Wayback copy of 2026-11-25). verify_sign follows the
// official SSLCommerz-PHP library (github.com/sslcommerz/SSLCommerz-PHP); it is only a first filter, the validation
// API decides. See docs/softochain/BD-PAYMENTS.md.
import { createHash } from 'node:crypto'
import {
  fetchJson,
  fromDecimal,
  GatewayError,
  sameText,
  toDecimal,
  type GatewayAdapter,
  type GatewayContext,
  type PaymentRecord,
  type Verdict,
} from '@shopnex/bd-payments'

export const HOSTS = { sandbox: 'https://sandbox.sslcommerz.com', live: 'https://securepay.sslcommerz.com' }
const host = (ctx: GatewayContext) => HOSTS[ctx.mode]
const md5 = (s: string) => createHash('md5').update(s).digest('hex')

/**
 * The IPN / redirect's verify_sign: md5 of the fields named in verify_key plus store_passwd=md5(password), sorted by
 * key and joined as k=v&. False when absent or wrong.
 */
export function verifySign(params: Record<string, string>, storePassword: string): boolean {
  const sign = params.verify_sign
  const keys = params.verify_key
  if (!sign || !keys) return false
  const data: Record<string, string> = { store_passwd: md5(storePassword) }
  for (const k of keys.split(',')) if (k) data[k] = params[k] ?? ''
  const joined = Object.keys(data)
    .sort()
    .map((k) => `${k}=${data[k]}`)
    .join('&')
  return sameText(md5(`${joined}&`), sign.toLowerCase()) || sameText(md5(joined), sign.toLowerCase())
}

type Validation = {
  status?: string
  tran_id?: string
  val_id?: string
  amount?: string
  currency?: string
  currency_type?: string
  currency_amount?: string
  bank_tran_id?: string
  risk_level?: string
  APIConnect?: string
}

const query = (ctx: GatewayContext, extra: Record<string, string>) =>
  new URLSearchParams({ ...extra, store_id: ctx.creds.storeId!, store_passwd: ctx.creds.storePassword!, format: 'json' })

/** A validated SSLCommerz transaction → verdict. The amount in the currency the session asked for (currency_type). */
export function verdictOf(v: Validation, record: PaymentRecord): Verdict {
  const status = (v.status ?? '').toUpperCase()
  if (status === 'VALID' || status === 'VALIDATED') {
    if (v.tran_id !== record.ref) return { status: 'failed', reason: 'SSLCommerz transaction belongs to another order' }
    const currency = (v.currency_type || v.currency || '').toUpperCase()
    const cents = fromDecimal(v.currency_amount || v.amount)
    if (cents === null || !currency) return { status: 'pending', reason: 'SSLCommerz answered without an amount' }
    return {
      status: 'paid',
      amountCents: cents,
      currency,
      externalId: v.bank_tran_id || v.val_id || '',
      refundData: { bankTranId: v.bank_tran_id ?? '', valId: v.val_id ?? '' },
    }
  }
  if (status === 'PENDING' || status === 'UNATTEMPTED' || status === '') return { status: 'pending', reason: status }
  return { status: 'failed', reason: `SSLCommerz payment ${status.toLowerCase().replace(/_/g, ' ')}` }
}

async function validate(ctx: GatewayContext, valId: string) {
  return fetchJson<Validation>(ctx.fetch, `${host(ctx)}/validator/api/validationserverAPI.php?${query(ctx, { val_id: valId, v: '1' })}`)
}

async function byTranId(ctx: GatewayContext, tranId: string) {
  const res = await fetchJson<{ APIConnect?: string; no_of_trans_found?: number | string; element?: Validation[] }>(
    ctx.fetch,
    `${host(ctx)}/validator/api/merchantTransIDvalidationAPI.php?${query(ctx, { tran_id: tranId, v: '1' })}`,
  )
  if (res.APIConnect && res.APIConnect !== 'DONE') throw new GatewayError(`SSLCommerz API: ${res.APIConnect}`)
  return res.element ?? []
}

export const sslcommerzGateway: GatewayAdapter = {
  id: 'sslcommerz',
  name: 'SSLCommerz',
  gateway: 'sslcommerz',
  description: 'Cards, mobile banking (bKash, Nagad, Rocket…) and internet banking through SSLCommerz.',
  currencies: ['BDT', 'USD', 'EUR', 'GBP', 'SGD', 'INR', 'MYR'],
  keysHelp:
    'Your SSLCommerz Store ID and Store Password (sandbox: register at developer.sslcommerz.com/registration; live: from your SSLCommerz manager). For refunds through the API, SSLCommerz must whitelist this server’s IP. The password is stored encrypted in your shop.',
  fields: [
    { name: 'storeId', label: 'Store ID' },
    { name: 'storePassword', label: 'Store password', secret: true },
  ],

  async test(ctx) {
    // A query for an id that doesn't exist: APIConnect DONE means the store id and password are accepted
    await byTranId(ctx, `SNXTEST${Date.now()}`)
    return 'SSLCommerz accepted the store ID and password.'
  },

  async create(ctx, input) {
    if (input.currency === 'BDT' && (input.amountCents < 1000 || input.amountCents > 50_000_000))
      throw new GatewayError('SSLCommerz takes 10.00 to 500000.00 BDT per payment')
    const body = new URLSearchParams({
      store_id: ctx.creds.storeId!,
      store_passwd: ctx.creds.storePassword!,
      total_amount: toDecimal(input.amountCents),
      currency: input.currency,
      tran_id: input.ref,
      success_url: input.callbackUrl,
      fail_url: input.callbackUrl,
      cancel_url: input.callbackUrl,
      ipn_url: input.ipnUrl,
      cus_name: input.customer.name || input.customer.email,
      cus_email: input.customer.email,
      cus_add1: 'N/A',
      cus_city: 'N/A',
      cus_country: 'Bangladesh',
      cus_phone: input.customer.phone || 'N/A',
      shipping_method: 'NO',
      num_of_item: '1',
      product_name: `Order #${input.orderNumber}`,
      product_category: 'ecommerce',
      product_profile: 'general',
      value_a: input.sessionId,
    })
    const res = await fetchJson<{ status?: string; GatewayPageURL?: string; sessionkey?: string; failedreason?: string }>(
      ctx.fetch,
      `${host(ctx)}/gwprocess/v4/api.php`,
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() },
    )
    if (res.status !== 'SUCCESS' || !res.GatewayPageURL)
      throw new GatewayError(`SSLCommerz: ${res.failedreason || 'no payment page'}`)
    return { redirectUrl: res.GatewayPageURL, gatewayId: res.sessionkey }
  },

  async confirm(ctx, record, { params }) {
    // A val_id from the IPN / redirect is used only after its verify_sign checks out, and then validated server-side
    if (params.val_id && params.tran_id === record.ref && verifySign(params, ctx.creds.storePassword!)) {
      return verdictOf(await validate(ctx, params.val_id), record)
    }
    const found = await byTranId(ctx, record.ref)
    const good = found.find((t) => ['VALID', 'VALIDATED'].includes((t.status ?? '').toUpperCase()))
    if (good?.val_id) return verdictOf(await validate(ctx, good.val_id), record)
    if (found.some((t) => (t.status ?? '').toUpperCase() === 'PENDING')) return { status: 'pending' }
    const last = found.at(-1)
    if (last) return verdictOf(last, record)
    // Nothing at SSLCommerz yet: the buyer came back without paying, or is still on the page
    const said = (params.status ?? '').toUpperCase()
    return said === 'FAILED' || said === 'CANCELLED'
      ? { status: 'failed', reason: `SSLCommerz payment ${said.toLowerCase()}` }
      : { status: 'pending' }
  },

  async refund(ctx, record, input) {
    const bankTranId = record.refundData?.bankTranId
    if (!bankTranId) throw new GatewayError('This SSLCommerz payment has no bank transaction to refund')
    const res = await fetchJson<{ APIConnect?: string; status?: string; refund_ref_id?: string; errorReason?: string }>(
      ctx.fetch,
      `${host(ctx)}/validator/api/merchantTransIDvalidationAPI.php?${query(ctx, {
        bank_tran_id: bankTranId,
        // Mandatory since 2025-02-24: our refund session id, 30 chars max
        refund_trans_id: input.refundId.replace(/-/g, '').slice(0, 30),
        refund_amount: toDecimal(input.amountCents),
        refund_remarks: input.reason.slice(0, 255),
        v: '1',
      })}`,
    )
    if (res.APIConnect !== 'DONE') throw new GatewayError(`SSLCommerz refund: ${res.APIConnect ?? 'no answer'}`)
    if (res.status !== 'success' || !res.refund_ref_id)
      throw new GatewayError(`SSLCommerz refused the refund: ${res.errorReason || res.status || 'unknown'}`)
    // Accepted by SSLCommerz (it reaches the buyer's account later; status by refund_ref_id)
    return { status: 'done', externalId: res.refund_ref_id }
  },
}
