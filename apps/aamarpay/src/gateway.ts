// aamarPay (JSON API): initiate → buyer pays on payment_url → aamarPay POSTs the result to success/fail/cancel URL →
// we ask the Search Transaction API for our mer_txnid (server to server) and only a "Successful" answer (status code 2)
// for our transaction and amount is money. aamarPay has no refund API: refunds are made in its merchant panel.
//
// Official docs (aamarpay.readme.io, read 2026-12-23): reference/initiate-payment-json, search-transaction,
// sandbox-credentials-1, instant-payment-notification. See docs/softochain/BD-PAYMENTS.md.
import {
  fetchJson,
  fromDecimal,
  GatewayError,
  toDecimal,
  type GatewayAdapter,
  type GatewayContext,
  type PaymentRecord,
  type Verdict,
} from '@shopnex/bd-payments'

export const HOSTS = { sandbox: 'https://sandbox.aamarpay.com', live: 'https://secure.aamarpay.com' }
const host = (ctx: GatewayContext) => HOSTS[ctx.mode]

type Trx = {
  pay_status?: string
  status_code?: string | number
  mer_txnid?: string
  pg_txnid?: string
  amount?: string
  currency?: string
  currency_merchant?: string
  amount_original?: string
  store_amount?: string
  error?: string
}

/** A Search Transaction answer → verdict. Only "Successful" (status code 2) for our mer_txnid is money. */
export function verdictOf(t: Trx, record: PaymentRecord): Verdict {
  const code = String(t.status_code ?? '')
  const status = (t.pay_status ?? '').toLowerCase()
  if (t.mer_txnid && t.mer_txnid !== record.ref) return { status: 'failed', reason: 'aamarPay transaction belongs to another order' }
  if (code === '2' || status === 'successful') {
    if (t.mer_txnid !== record.ref) return { status: 'pending', reason: 'aamarPay answered without our transaction id' }
    // amount_original/currency_merchant: what the merchant asked for (amount may be in the buyer's card currency)
    const cents = fromDecimal(t.amount_original || t.amount)
    const currency = (t.currency_merchant || t.currency || '').toUpperCase()
    if (cents === null || !currency) return { status: 'pending', reason: 'aamarPay answered without an amount' }
    return { status: 'paid', amountCents: cents, currency, externalId: t.pg_txnid || t.mer_txnid }
  }
  if (code === '7' || status === 'failed') return { status: 'failed', reason: 'aamarPay payment failed' }
  if (status === 'cancelled' || status === 'canceled') return { status: 'failed', reason: 'aamarPay payment cancelled' }
  return { status: 'pending', reason: t.pay_status || t.error }
}

async function search(ctx: GatewayContext, tranId: string): Promise<Trx> {
  const q = new URLSearchParams({
    request_id: tranId,
    store_id: ctx.creds.storeId!,
    signature_key: ctx.creds.signatureKey!,
    type: 'json',
  })
  const res = await fetchJson<Trx | Trx[]>(ctx.fetch, `${host(ctx)}/api/v1/trxcheck/request.php?${q}`)
  return Array.isArray(res) ? (res[0] ?? {}) : res
}

export const aamarpayGateway: GatewayAdapter = {
  id: 'aamarpay',
  name: 'aamarPay',
  gateway: 'aamarpay',
  description: 'Cards, bKash, Nagad, Rocket and internet banking through aamarPay.',
  currencies: ['BDT', 'USD'],
  keysHelp:
    'Your aamarPay Store ID and Signature Key (sandbox: store "aamarpaytest" with the sandbox key from aamarpay.readme.io; live: from aamarPay after onboarding). The key is stored encrypted in your shop.',
  refundUnsupported: 'aamarPay has no refund API: make the refund in your aamarPay merchant panel, then mark it refunded here.',
  fields: [
    { name: 'storeId', label: 'Store ID' },
    { name: 'signatureKey', label: 'Signature key', secret: true },
  ],

  async test(ctx) {
    const res = await search(ctx, `SNXTEST${Date.now()}`)
    // A bad store/key answers with an error naming them; an unknown transaction is otherwise fine
    if (res.error && /store|signature|key|invalid/i.test(res.error) && !/not found|no (data|record)/i.test(res.error))
      throw new GatewayError(`aamarPay: ${res.error}`)
    return 'aamarPay accepted the store ID and signature key.'
  },

  async create(ctx, input) {
    const res = await fetchJson<{ result?: string | boolean; payment_url?: string } & Record<string, unknown>>(
      ctx.fetch,
      `${host(ctx)}/jsonpost.php`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          store_id: ctx.creds.storeId,
          signature_key: ctx.creds.signatureKey,
          tran_id: input.ref,
          amount: toDecimal(input.amountCents),
          currency: input.currency,
          desc: `Order #${input.orderNumber}`,
          cus_name: input.customer.name || input.customer.email,
          cus_email: input.customer.email,
          cus_phone: input.customer.phone || 'N/A',
          success_url: input.callbackUrl,
          fail_url: input.callbackUrl,
          cancel_url: input.callbackUrl,
          opt_a: input.sessionId,
          type: 'json',
        }),
      },
    )
    if (String(res.result) !== 'true' || !res.payment_url) {
      const why = Object.values(res).find((v) => typeof v === 'string' && v !== 'false')
      throw new GatewayError(`aamarPay: ${why ?? 'no payment page'}`)
    }
    return { redirectUrl: res.payment_url }
  },

  async confirm(ctx, record) {
    // Whatever the POST back says, the Search Transaction API decides
    return verdictOf(await search(ctx, record.ref), record)
  },
}
