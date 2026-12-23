// Nagad Online Payment (remote payment gateway API v-0.2.0): initialize (RSA-encrypted, signed) → complete with the
// amount → buyer pays on callBackUrl → Nagad redirects to our callback with payment_ref_id → we ask
// verify/payment/{paymentRefId} server-side and only status "Success" for our orderId and amount is money.
//
// UNVERIFIED: Nagad publishes no public API docs (merchants get a PDF at onboarding). Everything here follows the
// widely used open-source client github.com/codeboxrcodehub/nagad (and its forks); field names, endpoints and padding
// are to be checked against the merchant PDF before going live. Refunds: no API used (merchant panel).
// See docs/softochain/BD-PAYMENTS.md.
import { constants, createPrivateKey, createPublicKey, createSign, createVerify, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto'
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

export const HOSTS = {
  sandbox: 'http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs',
  live: 'https://api.mynagad.com/api/dfs',
}
const host = (ctx: GatewayContext) => (ctx.creds.baseUrl?.replace(/\/$/, '') || HOSTS[ctx.mode])

/** Keys are often handed over as bare base64; accept that or full PEM */
export function pem(key: string, kind: 'PUBLIC KEY' | 'PRIVATE KEY'): string {
  const k = key.trim()
  if (k.includes('-----BEGIN')) return k
  const body = k.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----`
}

const keysOf = (ctx: GatewayContext) => {
  try {
    return {
      priv: createPrivateKey(pem(ctx.creds.merchantPrivateKey!, 'PRIVATE KEY')),
      nagad: createPublicKey(pem(ctx.creds.nagadPublicKey!, 'PUBLIC KEY')),
    }
  } catch {
    throw new GatewayError('The merchant private key or the Nagad public key is not a valid RSA key')
  }
}

/** Nagad's datetime: YYYYMMDDHHmmss in Bangladesh time (UTC+6, no DST) */
export function nagadTime(now = Date.now()): string {
  return new Date(now + 6 * 3600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14)
}

/** Nagad's orderId: alphanumeric, at most 20 characters (unverified limit): the first 20 of our ref */
export const orderIdOf = (ref: string) => ref.slice(0, 20)

export function seal(data: unknown, nagadKey: ReturnType<typeof createPublicKey>) {
  return publicEncrypt({ key: nagadKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.stringify(data))).toString('base64')
}
export function sign(data: unknown, priv: ReturnType<typeof createPrivateKey>) {
  return createSign('RSA-SHA256').update(JSON.stringify(data)).sign(priv, 'base64')
}
export function open(sealed: string, priv: ReturnType<typeof createPrivateKey>): Record<string, string> {
  return JSON.parse(privateDecrypt({ key: priv, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(sealed, 'base64')).toString('utf8'))
}
export function signedBy(data: string, signature: string, key: ReturnType<typeof createPublicKey>) {
  return createVerify('RSA-SHA256').update(data).verify(key, signature, 'base64')
}

const headers = (ctx: GatewayContext) => ({
  'content-type': 'application/json',
  accept: 'application/json',
  'X-KM-Api-Version': 'v-0.2.0',
  'X-KM-IP-V4': ctx.creds.serverIp || '127.0.0.1',
  'X-KM-Client-Type': 'PC_WEB',
})

type NagadError = { reason?: string; message?: string; status?: string }
const problem = (r: NagadError) => r.reason || r.message || 'unknown error'

/** Step 1: a payment reference and challenge for our order (no money moves) */
async function initialize(ctx: GatewayContext, orderId: string) {
  const { priv, nagad } = keysOf(ctx)
  const merchantId = ctx.creds.merchantId!
  const datetime = nagadTime()
  const sensitive = { merchantId, datetime, orderId, challenge: randomBytes(20).toString('hex') }
  const res = await fetchJson<{ sensitiveData?: string; signature?: string } & NagadError>(
    ctx.fetch,
    `${host(ctx)}/check-out/initialize/${encodeURIComponent(merchantId)}/${encodeURIComponent(orderId)}?locale=EN`,
    {
      method: 'POST',
      headers: headers(ctx),
      body: JSON.stringify({ dateTime: datetime, sensitiveData: seal(sensitive, nagad), signature: sign(sensitive, priv) }),
    },
  )
  if (!res.sensitiveData || !res.signature) throw new GatewayError(`Nagad: ${problem(res)}`)
  let data: Record<string, string>
  try {
    data = open(res.sensitiveData, priv)
  } catch {
    throw new GatewayError('Nagad answered, but its reply could not be decrypted with your merchant private key')
  }
  // Nagad signs the decrypted JSON (some versions the sealed string): either is accepted
  if (!signedBy(JSON.stringify(data), res.signature, nagad) && !signedBy(res.sensitiveData, res.signature, nagad))
    throw new GatewayError('Nagad reply signature did not verify with the Nagad public key')
  if (!data.paymentReferenceId || !data.challenge) throw new GatewayError('Nagad did not return a payment reference')
  return { merchantId, paymentReferenceId: data.paymentReferenceId, challenge: data.challenge, priv, nagad }
}

type Verify = {
  merchantId?: string
  orderId?: string
  paymentRefId?: string
  amount?: string
  issuerPaymentRefNo?: string
  status?: string
  statusCode?: string
} & NagadError

/** verify/payment → verdict. Only "Success" for our merchant and orderId is money. */
export function verdictOf(v: Verify, record: PaymentRecord, merchantId: string): Verdict {
  const status = (v.status ?? '').toLowerCase()
  if (v.orderId && v.orderId !== orderIdOf(record.ref)) return { status: 'failed', reason: 'Nagad payment belongs to another order' }
  if (v.merchantId && v.merchantId !== merchantId) return { status: 'failed', reason: 'Nagad payment belongs to another merchant' }
  if (status === 'success') {
    const cents = fromDecimal(v.amount)
    if (cents === null || !v.orderId) return { status: 'pending', reason: 'Nagad answered without an amount or order' }
    return {
      status: 'paid',
      amountCents: cents,
      currency: 'BDT',
      externalId: v.issuerPaymentRefNo || v.paymentRefId || '',
      refundData: { paymentRefId: v.paymentRefId ?? '' },
    }
  }
  if (['aborted', 'cancelled', 'canceled', 'failed', 'fraud'].includes(status) || status.includes('fail'))
    return { status: 'failed', reason: `Nagad payment ${status}` }
  return { status: 'pending', reason: v.status || problem(v) }
}

export const nagadGateway: GatewayAdapter = {
  id: 'nagad',
  name: 'Nagad',
  gateway: 'nagad',
  description: 'Pay with Nagad.',
  currencies: ['BDT'],
  unverified:
    'Nagad publishes no public API documentation. This integration follows a widely used open-source client; test it in Nagad’s sandbox with your merchant PDF before taking live payments.',
  keysHelp:
    'From your Nagad merchant onboarding: merchant ID, your merchant RSA private key (its public half registered with Nagad) and the Nagad public key. The private key is stored encrypted in your shop.',
  refundUnsupported: 'Refund Nagad payments in your Nagad merchant panel, then mark the refund done here.',
  fields: [
    { name: 'merchantId', label: 'Merchant ID' },
    { name: 'merchantPrivateKey', label: 'Merchant private key (RSA)', secret: true, help: 'PEM or bare base64 (PKCS#8)' },
    { name: 'nagadPublicKey', label: 'Nagad public key', help: 'PEM or bare base64' },
    { name: 'serverIp', label: 'Server IP', optional: true, help: 'The IPv4 address Nagad whitelisted for you, if asked' },
    { name: 'baseUrl', label: 'API base URL', optional: true, placeholder: HOSTS.live, help: 'Leave empty unless Nagad gave you another' },
  ],

  async test(ctx) {
    keysOf(ctx)
    // An initialize alone moves no money and proves both keys and the merchant id
    await initialize(ctx, `T${Date.now()}`.slice(0, 20))
    return 'Nagad accepted the merchant ID and keys.'
  },

  async create(ctx, input) {
    if (input.currency !== 'BDT') throw new GatewayError('Nagad takes BDT only')
    const orderId = orderIdOf(input.ref)
    const init = await initialize(ctx, orderId)
    const sensitive = {
      merchantId: init.merchantId,
      orderId,
      currencyCode: '050',
      amount: toDecimal(input.amountCents),
      challenge: init.challenge,
    }
    const res = await fetchJson<{ status?: string; callBackUrl?: string } & NagadError>(
      ctx.fetch,
      `${host(ctx)}/check-out/complete/${encodeURIComponent(init.paymentReferenceId)}`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({
          sensitiveData: seal(sensitive, init.nagad),
          signature: sign(sensitive, init.priv),
          merchantCallbackURL: input.callbackUrl,
          additionalMerchantInfo: { orderNumber: input.orderNumber },
        }),
      },
    )
    if ((res.status ?? '').toLowerCase() !== 'success' || !res.callBackUrl) throw new GatewayError(`Nagad: ${problem(res)}`)
    return { redirectUrl: res.callBackUrl, gatewayId: init.paymentReferenceId }
  },

  async confirm(ctx, record, { params, source }) {
    // The callback's payment_ref_id is used only if it is the one Nagad gave us for this order
    const said = params.payment_ref_id
    if (source === 'callback' && said && record.gatewayId && said !== record.gatewayId)
      return { status: 'pending', reason: 'callback for another payment' }
    const ref = record.gatewayId
    if (!ref) return { status: 'failed', reason: 'No Nagad payment was created' }
    const v = await fetchJson<Verify>(ctx.fetch, `${host(ctx)}/verify/payment/${encodeURIComponent(ref)}`, {
      headers: headers(ctx),
    })
    const verdict = verdictOf(v, record, ctx.creds.merchantId!)
    // A buyer back from an aborted / failed page whose payment Nagad still calls pending has not paid
    if (verdict.status === 'pending' && source === 'callback' && /abort|cancel|fail/i.test(params.status ?? ''))
      return { status: 'failed', reason: `Nagad payment ${params.status!.toLowerCase()}` }
    return verdict
  },
}
