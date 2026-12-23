// What every courier app shares: the adapter a courier implements, and the normalized parcel and status model.

export type Mode = 'sandbox' | 'live'

/** Where a parcel is, in the kit's words. Each adapter maps its courier's statuses onto these. */
export type CourierStatus =
  | 'booked'
  | 'picked_up'
  | 'in_transit'
  | 'out_for_delivery'
  | 'on_hold'
  | 'delivered'
  | 'partial_delivered'
  | 'returning'
  | 'returned'
  | 'cancelled'
  | 'failed'

/** What the order sees. `shipped` fulfils the order; the others are recorded and published to the order's fields. */
export type FulfilmentEventKind = 'shipped' | 'in_transit' | 'delivered' | 'returned' | 'cancelled'

export type CredentialField = {
  name: string
  label: string
  /** Sealed in the shop's storage, never shown again, never sent to the browser */
  secret?: boolean
  /** May be left empty */
  optional?: boolean
  help?: string
  placeholder?: string
}

/** A courier's credentials as the merchant entered them (field name → value) */
export type Credentials = Record<string, string>

export type Place = { id: string; name: string }

export type LocationKind = 'city' | 'zone' | 'area'

export type LocationIds = { cityId?: string; zoneId?: string; areaId?: string; areaName?: string }

/** Everything an adapter needs for one call: the shop's credentials and mode, and the (mockable) transport */
export type CourierCtx = {
  creds: Credentials
  mode: Mode
  /** The shop's pickup store, as the courier knows it */
  storeId?: string
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
}

export type BookingInput = {
  orderId: string
  orderNumber: number
  /** The merchant's own reference sent to the courier (invoice / merchant order id) */
  reference: string
  recipient: { name: string; phone: string; address: string; city: string; zone: string; zip: string }
  /** Cash to collect, whole taka (0 when the order is already paid) */
  codAmount: number
  weightKg: number
  itemCount: number
  /** Declared goods value, whole taka */
  valueAmount: number
  description: string
  note: string
  location: LocationIds
}

export type BookingResult = {
  consignmentId: string
  trackingCode?: string
  trackingUrl?: string
  deliveryFee?: number
  status: CourierStatus
  rawStatus?: string
}

export type StatusUpdate = {
  consignmentId?: string
  reference?: string
  status: CourierStatus
  rawStatus: string
  message?: string
  at?: string
}

export type WebhookCheck =
  | { ok: true; respondHeaders?: Record<string, string>; update: StatusUpdate | null }
  | { ok: false; reason: string }

export type BulkBookingOutcome = { ok: true; result: BookingResult } | { ok: false; error: string }

export type Capabilities = {
  /** The courier's API can cancel a parcel (false: cancelling only marks it here and tells the merchant) */
  cancel: boolean
  /** One request books many parcels and answers per parcel */
  nativeBulk: boolean
  /** The courier calls us when a status changes */
  webhook: boolean
  /** The courier's API serves city/zone/area (or area) lists */
  locations: boolean
  /** The courier's API lists/creates pickup stores */
  stores: boolean
}

export interface CourierAdapter {
  /** URL-safe id: also the app's schema suffix and the tracking company name's source */
  id: string
  name: string
  /**
   * false: the request and response shapes come from third-party sources (SDKs, plugin docs, mirrors), not the
   * courier's own current documentation. docs/softochain/COURIERS.md lists what is confirmed and what is not.
   */
  verified: boolean
  unverifiedNote?: string
  /** true: no usable public documentation exists at all: booking stays off until the merchant switches it on knowingly */
  requiresOptIn?: boolean
  credentialFields: CredentialField[]
  capabilities: Capabilities
  /** Where the courier's webhook secret comes from: we generate it for the merchant to paste, or the courier gives one */
  webhookSecret: 'generated' | 'provided' | 'none'
  /** Checks the credentials with the courier. Throws with a message that holds no secret. */
  connect(ctx: CourierCtx): Promise<void>
  listStores(ctx: CourierCtx): Promise<Place[]>
  listLocations(ctx: CourierCtx, kind: LocationKind, parentId?: string): Promise<Place[]>
  /** Finds the courier's location ids for an order's address: {} when it can't (the courier may still parse the address) */
  locate(ctx: CourierCtx, address: { city: string; zone: string; zip: string; text: string }): Promise<LocationIds>
  book(ctx: CourierCtx, input: BookingInput): Promise<BookingResult>
  /** Courier-side bulk booking; absent when it has none (the kit books one by one) */
  bookBulk?(ctx: CourierCtx, inputs: BookingInput[]): Promise<BulkBookingOutcome[]>
  cancel(ctx: CourierCtx, consignmentId: string, reason: string): Promise<void>
  fetchStatus(ctx: CourierCtx, consignmentId: string): Promise<StatusUpdate>
  /** The courier's public tracking page for a parcel, when it has one */
  trackingUrl?(result: { consignmentId: string; trackingCode?: string }): string | null
  /** Validates a webhook call (secret check) and parses it. Never throws: a bad call is {ok:false}. */
  webhook?(request: { headers: Headers; rawBody: string }, secret: string): WebhookCheck
}

/** What an adapter's call failed with: `retryable` says whether trying again can help */
export class CourierError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'CourierError'
  }
}
