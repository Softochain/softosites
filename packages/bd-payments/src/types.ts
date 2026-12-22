// The contract between the shared core and one Bangladeshi gateway (bKash, Nagad, SSLCommerz, aamarPay).
// The core owns ShopNex (signed requests, sessions, idempotency, amounts, refunds bookkeeping, settings); an
// adapter only speaks its gateway's HTTP API, and must confirm every payment server-side with the gateway's own
// validation / query / execute API. A browser redirect or callback alone is never proof of payment.

export type Mode = 'sandbox' | 'live'

/** The merchant's keys for the gateway (field name → value), stored sealed in the shop */
export type Credentials = Record<string, string>

export type GatewayContext = {
  creds: Credentials
  mode: Mode
  /** Injected so tests use a mocked gateway; production is globalThis.fetch */
  fetch: typeof fetch
  /** Per-shop memory for this process (bKash keeps its grant token here) */
  cache: Map<string, unknown>
}

export type Field = {
  name: string
  label: string
  /** Stored sealed and never shown back */
  secret?: boolean
  /** May be left empty */
  optional?: boolean
  placeholder?: string
  help?: string
}

export type CreateInput = {
  /** Our id for this payment at the gateway (tran_id / invoice number): 22 alphanumerics, reversible to the session */
  ref: string
  sessionId: string
  amountCents: number
  currency: string
  orderNumber: number
  customer: { email: string; name: string | null; phone?: string | null }
  /** Where the gateway sends the buyer back (success, failure and cancel all land here; the core checks) */
  callbackUrl: string
  /** Server-to-server notification URL (gateways that support one) */
  ipnUrl: string
}

export type Created = {
  /** The hosted payment page */
  redirectUrl: string
  /** The gateway's own id for the payment (bKash paymentId, Nagad paymentReferenceId, SSLCommerz sessionkey) */
  gatewayId?: string
}

/** What the core keeps per payment session (shop data `pay:<sessionId>`) */
export type PaymentRecord = {
  sessionId: string
  ref: string
  gatewayId?: string
  amountCents: number
  currency: string
  mode: Mode
  returnUrl: string
  redirectUrl: string
  status: 'created' | 'paid' | 'failed' | 'mismatch'
  /** ShopNex accepted the resolve (a paid record not yet notified is retried) */
  notified: boolean
  externalId?: string
  /** What a refund needs later (bKash paymentId + trxId, SSLCommerz bank_tran_id) */
  refundData?: Record<string, string>
  reason?: string
}

export type ConfirmInput = {
  /** Query string and form fields of the callback / IPN, as strings. Untrusted: only a hint of where to look */
  params: Record<string, string>
  source: 'callback' | 'ipn' | 'reconcile'
}

export type Verdict =
  | { status: 'paid'; amountCents: number; currency: string; externalId: string; refundData?: Record<string, string> }
  | { status: 'failed'; reason: string }
  /** Not final yet (or the gateway can't say right now): leave the session pending; reconciliation asks again */
  | { status: 'pending'; reason?: string }

export type RefundInput = {
  refundId: string
  amountCents: number
  currency: string
  reason: string
}

export type RefundResult =
  | { status: 'done'; externalId: string }
  /** Accepted, not settled: the gateway is asked again on the next reconcile of this refund */
  | { status: 'pending'; externalId?: string }

export interface GatewayAdapter {
  /** bkash | nagad | sslcommerz | aamarpay */
  id: string
  /** Shown at checkout and in Settings → Payments */
  name: string
  /** Registered as the payment method's gateway (orders' payment gateway) */
  gateway: string
  description: string
  fields: Field[]
  currencies: string[]
  /** Parts of this integration built from unofficial sources (see docs/softochain/BD-PAYMENTS.md) */
  unverified?: string
  /** Where the merchant gets the keys */
  keysHelp: string
  /** Checks the keys with the gateway (throws with a merchant-readable message) */
  test(ctx: GatewayContext): Promise<string>
  create(ctx: GatewayContext, input: CreateInput): Promise<Created>
  /** Asks the gateway what happened to this payment. Must use a server-side API; never trusts params alone */
  confirm(ctx: GatewayContext, record: PaymentRecord, input: ConfirmInput): Promise<Verdict>
  /** Absent: refunds are made in the gateway's merchant panel and the refund session is rejected with this note */
  refund?(ctx: GatewayContext, record: PaymentRecord, input: RefundInput): Promise<RefundResult>
  refundUnsupported?: string
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}
