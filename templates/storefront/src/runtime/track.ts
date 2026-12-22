// /shopnex/track.js: the SoftoChain tracking bus, loaded on pages of shops that turned on GA4, GTM, Meta or TikTok
// (Settings → Marketing; core/marketing adds it). The contract is docs/softochain/TRACKING-EVENTS.md:
//
//   softoTrack('AddToCart', { value: 25, currency: 'USD', items: [{ id: 'sku-1', name: 'Mug', price: 25, quantity: 1 }] })
//
// Events: PageView, ViewContent, AddToCart, InitiateCheckout, Purchase, Lead. Calls made before this file arrives are
// queued by the stub in the head (window.softoTrack.q) and replayed here.
//
// Each event gets one event id, used for the browser pixel and for the copy the server sends (Meta Conversions API,
// TikTok Events API), so the platforms count it once. Pixels load late (when the browser is idle, or at the first
// interaction, as the shop chose) and only with the visitor's consent: GA4 and GTM need "analytics", Meta and TikTok
// need "marketing" (src/runtime/consent.ts). Built by scripts/themes.mjs into built/track.js.

type EventName = 'PageView' | 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase' | 'Lead'
type Item = { id: string; name?: string; price?: number; quantity?: number; variant?: string }
export type TrackData = {
  eventId?: string
  value?: number
  currency?: string
  items?: Item[]
  orderId?: string
  /** Lead: the contact details from the form; hashed on the server for Meta and TikTok, never sent to a pixel as is */
  email?: string
  phone?: string
  [key: string]: unknown
}
type Settings = {
  ga4: string | null
  gtm: string | null
  meta: string | null
  tiktok: string | null
  consent: boolean
  loading: 'idle' | 'interaction' | 'immediate'
  server: { meta: boolean; tiktok: boolean; ga4: boolean }
}
type Consent = { analytics: boolean; marketing: boolean }
type Fn = ((...args: unknown[]) => void) & Record<string, unknown>

declare global {
  interface Window {
    softoTrack: ((event: EventName, data?: TrackData) => string | undefined) & { q?: IArguments[]; loaded?: boolean }
    dataLayer: unknown[]
    gtag?: (...args: unknown[]) => void
    fbq?: Fn
    _fbq?: Fn
    ttq?: Fn & { load?: (id: string) => void; page?: () => void; track?: (...a: unknown[]) => void; instance?: unknown }
    TiktokAnalyticsObject?: string
    /** Calls made before this script, by the landing pages' fallback (docs/softochain/TRACKING-EVENTS.md) */
    softoTrackQueue?: { event: string; data?: Record<string, unknown> }[]
  }
}

/** The storefront's consent runtime (runtime/consent.ts); read loosely, since this script may run without it */
const consentApi = () =>
  (window as unknown as { shopnexConsent?: { get(): Consent; onChange(listener: (c: Consent) => void): unknown } }).shopnexConsent

const EVENTS: EventName[] = ['PageView', 'ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase', 'Lead']
const GA4: Record<EventName, string> = {
  PageView: 'page_view',
  ViewContent: 'view_item',
  AddToCart: 'add_to_cart',
  InitiateCheckout: 'begin_checkout',
  Purchase: 'purchase',
  Lead: 'generate_lead',
}
const TIKTOK: Record<EventName, string> = {
  PageView: 'Pageview',
  ViewContent: 'ViewContent',
  AddToCart: 'AddToCart',
  InitiateCheckout: 'InitiateCheckout',
  Purchase: 'CompletePayment',
  Lead: 'SubmitForm',
}
const SERVER_EVENTS: EventName[] = ['ViewContent', 'AddToCart', 'InitiateCheckout', 'Lead']

function readSettings(): Settings | null {
  try {
    return JSON.parse(document.getElementById('softo-marketing')?.textContent ?? 'null') as Settings | null
  } catch {
    return null
  }
}

const settings = readSettings()

export function newEventId() {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  return `ev_${Date.now().toString(36)}_${random.slice(0, 20)}`
}

const cookie = (name: string) =>
  document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1)

function setCookie(name: string, value: string, days: number) {
  const secure = location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${name}=${value}; Max-Age=${days * 86400}; Path=/; SameSite=Lax${secure}`
}

function consent(): Consent {
  if (!settings?.consent) return { analytics: true, marketing: true }
  return consentApi()?.get() ?? { analytics: false, marketing: false }
}

/** fbclid / ttclid from an ad click: kept first-party so later events (and the order) still carry them */
function captureClickIds() {
  const params = new URLSearchParams(location.search)
  const fbclid = params.get('fbclid')
  if (fbclid && !cookie('_fbc')) setCookie('_fbc', `fb.1.${Date.now()}.${fbclid}`, 90)
  const ttclid = params.get('ttclid')
  if (ttclid) setCookie('_softo_ttclid', ttclid, 30)
}

function ids() {
  return {
    fbp: cookie('_fbp'),
    fbc: cookie('_fbc'),
    ttclid: cookie('_softo_ttclid') ?? new URLSearchParams(location.search).get('ttclid') ?? undefined,
    ttp: cookie('_ttp'),
    ga: cookie('_ga'),
  }
}

function cartToken(): string | undefined {
  try {
    return localStorage.getItem('shopnex-cart') ?? undefined
  } catch {
    return undefined
  }
}

// ---- loading the platforms' scripts -------------------------------------------------------------------------------

const loaded = { ga4: false, gtm: false, meta: false, tiktok: false }
const pending: [EventName, TrackData, string][] = []

function script(src: string) {
  const s = document.createElement('script')
  s.async = true
  s.src = src
  document.head.appendChild(s)
}

function loadGtag(id: string) {
  window.dataLayer = window.dataLayer || []
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer.push(arguments)
  }
  window.gtag('js', new Date())
  // PageView comes through the bus, so gtag doesn't send its own
  window.gtag('config', id, { send_page_view: false })
  script(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`)
}

function loadGtm(id: string) {
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
  script(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`)
}

function loadMeta(id: string) {
  if (!window.fbq) {
    const fbq = function (...args: unknown[]) {
      const self = fbq as unknown as Fn
      if (typeof self.callMethod === 'function') (self.callMethod as (...a: unknown[]) => void)(...args)
      else (self.queue as unknown[]).push(args)
    } as unknown as Fn
    fbq.push = fbq
    fbq.loaded = true
    fbq.version = '2.0'
    fbq.queue = []
    window.fbq = fbq
    window._fbq = fbq
    script('https://connect.facebook.net/en_US/fbevents.js')
  }
  window.fbq('init', id)
}

function loadTiktok(id: string) {
  const name = 'ttq'
  window.TiktokAnalyticsObject = name
  const ttq = (window.ttq ?? []) as unknown as Fn & unknown[]
  const methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie', 'holdConsent', 'revokeConsent', 'grantConsent']
  for (const m of methods)
    ttq[m] = (...args: unknown[]) => {
      ;(ttq as unknown[]).push([m, ...args])
    }
  window.ttq = ttq as never
  script(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=${name}`)
}

function loadAllowed() {
  if (!settings) return
  const c = consent()
  if (settings.ga4 && c.analytics && !loaded.ga4) {
    loadGtag(settings.ga4)
    loaded.ga4 = true
  }
  if (settings.gtm && c.analytics && !loaded.gtm) {
    loadGtm(settings.gtm)
    loaded.gtm = true
  }
  if (settings.meta && c.marketing && !loaded.meta) {
    loadMeta(settings.meta)
    loaded.meta = true
  }
  if (settings.tiktok && c.marketing && !loaded.tiktok) {
    loadTiktok(settings.tiktok)
    loaded.tiktok = true
  }
  // Events that happened before the scripts could load go to the platforms that are now allowed
  for (const [event, data, eventId] of pending.splice(0)) toPixels(event, data, eventId)
}

// ---- sending -----------------------------------------------------------------------------------------------------

const sentTo = new Map<string, Set<string>>()
function once(eventId: string, platform: string) {
  const set = sentTo.get(eventId) ?? new Set<string>()
  sentTo.set(eventId, set)
  if (set.has(platform)) return false
  set.add(platform)
  return true
}

function toPixels(event: EventName, data: TrackData, eventId: string) {
  if (!settings) return
  const value = typeof data.value === 'number' ? data.value : undefined
  const currency = data.currency
  const items = data.items ?? []
  let waiting = false

  // GTM: everything goes to the dataLayer, with the event id, for the container's own tags
  if (settings.gtm) {
    if (loaded.gtm) {
      if (once(eventId, 'gtm'))
        window.dataLayer.push({
          event: `softo.${event}`,
          softo_event: event,
          event_id: eventId,
          ecommerce: value !== undefined || items.length ? { value, currency, items: items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.price, quantity: i.quantity ?? 1, item_variant: i.variant })) } : undefined,
        })
    } else waiting = true
  }
  if (settings.ga4) {
    if (loaded.ga4 && window.gtag) {
      if (once(eventId, 'ga4'))
        window.gtag('event', GA4[event], {
          send_to: settings.ga4,
          event_id: eventId,
          ...(value !== undefined && { value, currency }),
          ...(data.orderId && { transaction_id: data.orderId }),
          ...(items.length && { items: items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.price, quantity: i.quantity ?? 1, item_variant: i.variant })) }),
        })
    } else waiting = true
  }
  if (settings.meta) {
    if (loaded.meta && window.fbq) {
      if (once(eventId, 'meta')) {
        const custom = {
          ...(value !== undefined && { value, currency }),
          ...(items.length && { content_ids: items.map((i) => i.id), content_type: 'product', contents: items.map((i) => ({ id: i.id, quantity: i.quantity ?? 1, item_price: i.price })), num_items: items.reduce((n, i) => n + (i.quantity ?? 1), 0) }),
        }
        window.fbq('track', event, custom, { eventID: eventId })
      }
    } else waiting = true
  }
  if (settings.tiktok) {
    if (loaded.tiktok && window.ttq) {
      if (once(eventId, 'tiktok')) {
        if (event === 'PageView') {
          ;(window.ttq as unknown as { load: (id: string) => void }).load?.(settings.tiktok)
          window.ttq.page?.()
        } else
          window.ttq.track?.(
            TIKTOK[event],
            {
              ...(value !== undefined && { value, currency }),
              ...(items.length && { contents: items.map((i) => ({ content_id: i.id, content_name: i.name, price: i.price, quantity: i.quantity ?? 1 })), content_type: 'product' }),
            },
            { event_id: eventId },
          )
      }
    } else waiting = true
  }
  if (waiting && pending.length < 50) pending.push([event, data, eventId])
}

/** The server's copy (Meta Conversions API, TikTok Events API), through the storefront's own origin */
function toServer(event: EventName, data: TrackData, eventId: string) {
  if (!settings || !(settings.server.meta || settings.server.tiktok)) return
  if (!SERVER_EVENTS.includes(event)) return
  const c = consent()
  if (!c.marketing) return
  const body = JSON.stringify({
    event,
    eventId,
    url: location.href.slice(0, 2000),
    value: typeof data.value === 'number' ? data.value : undefined,
    currency: typeof data.currency === 'string' ? data.currency : undefined,
    items: data.items?.slice(0, 50).map((i) => ({ id: String(i.id), name: i.name, price: i.price, quantity: i.quantity ?? 1, variant: i.variant })),
    consent: c,
    ids: ids(),
    cart: cartToken(),
    lead: event === 'Lead' && (data.email || data.phone) ? { email: data.email, phone: data.phone } : undefined,
  })
  try {
    if (navigator.sendBeacon?.('/shopnex/events', new Blob([body], { type: 'application/json' }))) return
  } catch {
    // fall back to fetch
  }
  void fetch('/shopnex/events', { method: 'POST', body, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(() => {})
}

/** The landing pages' payload (snake_case, GA4-shaped items) read as this bus's own */
function normalize(input: TrackData): TrackData {
  const data: TrackData = { ...input }
  if (data.eventId === undefined && typeof data.event_id === 'string') data.eventId = data.event_id
  if (data.orderId === undefined && (typeof data.order_id === 'string' || typeof data.order_id === 'number')) data.orderId = String(data.order_id)
  if (!data.items?.length && Array.isArray(data.contents)) {
    // Meta-shaped contents ({ id, quantity, item_price }) or GA4 items ({ item_id, item_name, price, quantity })
    data.items = (data.contents as Record<string, unknown>[]).map((c) => ({ id: String(c.id), quantity: Number(c.quantity) || 1, price: Number(c.item_price) || undefined }))
  }
  if (data.items?.length && (data.items as Record<string, unknown>[]).some((i) => i.id === undefined && i.item_id !== undefined)) {
    data.items = (data.items as Record<string, unknown>[]).map((i) => ({
      id: String(i.id ?? i.item_id),
      ...(i.item_name !== undefined || i.name !== undefined ? { name: String(i.name ?? i.item_name) } : {}),
      ...(i.item_variant !== undefined || i.variant !== undefined ? { variant: String(i.variant ?? i.item_variant) } : {}),
      ...(typeof i.price === 'number' && { price: i.price }),
      ...(typeof i.quantity === 'number' && { quantity: i.quantity }),
    }))
  }
  return data
}

function track(event: EventName, input: TrackData = {}): string | undefined {
  if (!EVENTS.includes(event)) return undefined
  const data = normalize(input)
  // A purchase uses the order as its id, like the server's copy from the order (order_<id>), so it is counted once
  const eventId =
    typeof data.eventId === 'string' && /^[A-Za-z0-9_.:-]{6,100}$/.test(data.eventId)
      ? data.eventId
      : event === 'Purchase' && data.orderId
        ? `order_${data.orderId}`
        : newEventId()
  // Contact details never go to a browser pixel
  const { email: _e, phone: _p, ...safe } = data
  toPixels(event, safe, eventId)
  toServer(event, data, eventId)
  window.dispatchEvent(new CustomEvent('softo:track', { detail: { event, eventId, data: { ...safe, event_id: eventId }, ts: Date.now() } }))
  return eventId
}

// ---- automatic events -------------------------------------------------------------------------------------------

type PageData = { template?: string; product?: { id: string; title: string; price: number; currency: string; variant?: string } }

function pageData(): PageData {
  try {
    return JSON.parse(document.getElementById('softo-page')?.textContent ?? '{}') as PageData
  } catch {
    return {}
  }
}

const minorDigits = (currency: string) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

type CartAdd = {
  merchandiseId: string
  quantity: number
  line?: { merchandise: { id: string; title: string; product: { id: string; title: string } }; cost: { amountPerQuantity: { amountMinor: number; currencyCode: string } } }
}

function autoEvents() {
  track('PageView')
  const page = pageData()
  if (page.template === 'product' && page.product) {
    const p = page.product
    track('ViewContent', { value: p.price, currency: p.currency, items: [{ id: p.id, name: p.title, price: p.price, quantity: 1, variant: p.variant }] })
  }
  // The SDK's addToCart (packages/storefront-sdk/src/cart.ts) tells us what was added
  document.addEventListener('shopnex:cart-add', (e) => {
    const detail = (e as CustomEvent<CartAdd>).detail
    if (!detail) return
    const line = detail.line
    const money = line?.cost.amountPerQuantity
    const price = money ? money.amountMinor / 10 ** minorDigits(money.currencyCode) : undefined
    track('AddToCart', {
      value: price !== undefined ? price * detail.quantity : undefined,
      currency: money?.currencyCode,
      items: [{ id: line?.merchandise.product.id ?? detail.merchandiseId, name: line?.merchandise.product.title, price, quantity: detail.quantity, variant: detail.merchandiseId }],
    })
  })
  // Going to checkout: a link or button to the hosted checkout, or anything marked data-softo-checkout
  document.addEventListener(
    'click',
    (e) => {
      const el = (e.target as Element | null)?.closest('a[href*="/checkout"], [data-softo-checkout], form[action*="/checkout"] button')
      if (el) track('InitiateCheckout', {})
    },
    { capture: true },
  )
  // A lead form: <form data-softo-lead> with email and/or phone fields
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target as HTMLFormElement | null
      if (!form?.matches?.('form[data-softo-lead]')) return
      const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value || undefined
      track('Lead', { email: field('email'), phone: field('phone') ?? field('tel') })
    },
    { capture: true },
  )
}

// ---- start ------------------------------------------------------------------------------------------------------

function start() {
  if (!settings || window.softoTrack?.loaded) return
  const queued = window.softoTrack?.q ?? []
  const bus = Object.assign(track, { loaded: true, q: [] as IArguments[] })
  window.softoTrack = bus
  captureClickIds()
  autoEvents()
  for (const args of queued) track(args[0] as EventName, args[1] as TrackData)
  // A landing page's own fallback may have queued events before this script arrived
  for (const item of window.softoTrackQueue?.splice(0) ?? []) track(item.event as EventName, (item.data ?? {}) as TrackData)

  const go = () => loadAllowed()
  if (settings.loading === 'immediate') go()
  else if (settings.loading === 'interaction') {
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart']
    const fire = () => {
      for (const ev of events) removeEventListener(ev, fire)
      go()
    }
    for (const ev of events) addEventListener(ev, fire, { once: true, passive: true })
    // Nobody interacted: load anyway after a while, so a page view is still counted
    setTimeout(fire, 8000)
  } else if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 3500 })
  else setTimeout(go, 1500)
  // A visitor who agrees later: load what is now allowed
  consentApi()?.onChange(() => loadAllowed())
  document.addEventListener('shopnex:consent', () => loadAllowed())
}

start()
