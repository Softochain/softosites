# Tracking events: the `window.softoTrack` contract

Pages emit shop events through one browser function. Pixels and analytics (Meta, TikTok, GA4, GTM, server-side
Conversions API) consume them. **Emitters do not talk to any pixel directly.**

Emitted today by: landing pages (`/lp/<slug>`, `modules/landing/src/render.ts`). The storefront theme can emit the same
events through the same function later.

## The function

```js
const eventId = window.softoTrack(eventName, data) // returns data.event_id (made if missing)
```

- If no other script has defined `window.softoTrack` first, the landing page defines a small fallback:
  - pushes `{ event, data, ts }` onto `window.softoTrackQueue` (array, created if missing);
  - dispatches `window` CustomEvent `'softo:track'` with `detail = { event, data, ts }`;
  - returns `data.event_id`.
- **A consumer may define `window.softoTrack` before the page script runs** (e.g. in `<head>`) and receive every
  call directly. Otherwise it reads `window.softoTrackQueue` for what already happened and listens to `'softo:track'`
  for the rest. Both ways see every event exactly once if the consumer drains the queue once and then listens.
- `event_id` is a random string per event, unique per page view. Send it as Meta `eventID` / TikTok `event_id` /
  GA4 `event_id` param so browser and server events deduplicate.
- Admin preview (live preview in the editor) emits **nothing**.

## Events

All events carry the common payload; `Purchase` adds order fields.

| Event | When (landing page) | Fires |
|---|---|---|
| `ViewContent` | page load, when the page has products | once per page view |
| `AddToCart` | first quantity +, variant/option change, or click on a "buy" CTA, with at least one line chosen | once per page view |
| `InitiateCheckout` | first typing into name/phone/address/email/note, or submit; fires `AddToCart` first if it has not fired | once per page view |
| `Purchase` | the order API answered with an order | once per order |

### Common payload

```jsonc
{
  "event_id": "k3x9…",               // always present
  "currency": "BDT",                 // ISO 4217
  "value": 2500,                     // major units (৳2,500), lines × price, before shipping
  "content_type": "product",
  "content_ids": ["<productId>"],     // product ids (Meta/TikTok)
  "contents": [{ "id": "<productId>", "variant_id": "<variantId>", "quantity": 2, "item_price": 1250 }],
  "items": [{ "item_id": "<productId>", "item_name": "Panjabi", "item_variant": "M", "price": 1250, "quantity": 2 }], // GA4 shape
  "num_items": 2,
  "landing_page": { "id": "<uuid>", "slug": "eid-panjabi", "template": "single-long" },
  "attribution": { "utmSource": "facebook", "utmMedium": "cpc", "utmCampaign": "eid", "utmContent": "…", "utmTerm": "…",
                   "fbclid": "…", "ttclid": "…", "gclid": "…", "referrer": "https://…" } // only keys that exist
}
```

`ViewContent` before anything is chosen (catalog/bundle pages start empty): `value` is the first product's default
price and `content_ids` lists every product on the page; `contents`/`items` may be empty.

### Purchase adds

```jsonc
{
  "event_id": "<same id the order API stored>",
  "order_id": "<uuid>",
  "order_number": 1042,
  "value": 2560,                      // order total incl. shipping, major units
  "currency": "BDT",
  "user_data": { "ph": "<sha256>", "em": "<sha256>|null" }
}
```

- `user_data.ph`: SHA-256 hex of the phone as digits with country code (BD `01712345678` → `8801712345678`).
- `user_data.em`: SHA-256 hex of the lower-cased email, `null` when none was given.
- Raw phone/email never reach the bus.

## Server side (for Conversions API / Events API)

Every landing order writes a `landing_orders` row: `order_id`, `order_number`, `landing_page_id`, `event_id` (the
same id as the browser `Purchase`), `attribution` (jsonb: the keys above plus `fbp` and `fbc` cookies), `total_cents`,
`currency`, `created_at`. A server-side sender should use `event_id` from that row so Meta/TikTok deduplicate it
against the pixel.

A retried submit with the same `event_id` returns the first order (no second order, no second row).

## Attribution capture (landing page)

- On load, `utm_source|medium|campaign|content|term`, `fbclid`, `ttclid`, `gclid` from the URL replace any earlier
  set; an outside `document.referrer` is kept as `referrer`.
- Stored in `localStorage['softo_lp_attr']` = `{ t, a }` for 7 days, so a buyer who returns without the ad link still
  carries the click.
- With `fbclid` and no `_fbc` cookie, the page sets `_fbc=fb.1.<ms>.<fbclid>` (90 days, path `/`, SameSite=Lax), as
  Meta's pixel would.
- The order request sends the attribution plus `fbp` (`_fbp` cookie) and `fbc`.

## Consumer checklist

1. Define `window.softoTrack` early, or drain `softoTrackQueue` then listen for `softo:track`.
2. Map names 1:1 to Meta standard events; TikTok: `ViewContent`, `AddToCart`, `InitiateCheckout`, `CompletePayment`
   (for `Purchase`); GA4: `view_item`, `add_to_cart`, `begin_checkout`, `purchase` (`transaction_id` = `order_id`).
3. Always pass `event_id` through.
4. Respect consent before loading third-party pixels; the bus itself sets no third-party cookies.

---

## The full bus on shop pages (modules/marketing)

When a shop turns on tracking in **Settings → Marketing & SEO**, every theme page gets the real bus below, defined in `<head>` before any page script, so it is the consumer the landing-page contract above describes. It reads the landing payload as its own: `event_id`/`order_id` (snake_case) and GA4-shaped `items` or Meta-shaped `contents` are accepted, and anything a landing fallback left in `window.softoTrackQueue` is replayed once. A landing order's server-side Purchase reuses the `event_id` stored in `landing_orders`, so pixel and Conversions API copies deduplicate.


The one way storefront code (themes, landing-page sections, custom code) reports a marketing event. The shop owner
connects GA4, Google Tag Manager, Meta Pixel + Conversions API and TikTok Pixel + Events API in
**Settings → Marketing and SEO**; every event sent through the bus reaches all of them, client side and (where turned
on) server side, with one shared event ID so each platform counts it once.

Code: `modules/marketing` (server), `templates/storefront/src/runtime/track.ts` (the bus, served as
`/shopnex/track.js`), `templates/storefront/src/core/marketing.ts` (adds it to pages).

### Calling it

```js
window.softoTrack(eventName, data) // returns the event ID used (string), or undefined for an unknown event
```

The head of every page with tracking on has a stub, so calls made before `/shopnex/track.js` loads are queued and
replayed. Always guard for pages without tracking:

```js
window.softoTrack?.('Lead', { email, phone })
```

### Events

| Event              | When                                   | Sent automatically                                  | Server-side copy |
| ------------------ | -------------------------------------- | --------------------------------------------------- | ---------------- |
| `PageView`         | every page                             | yes, on load                                        | no (volume)      |
| `ViewContent`      | a product (or offer) is shown          | yes, on product pages                               | Meta, TikTok     |
| `AddToCart`        | something went into the cart          | yes, from the SDK's `addToCart` (`shopnex:cart-add`) | Meta, TikTok     |
| `InitiateCheckout` | the buyer heads to checkout            | yes, clicks on `a[href*="/checkout"]`, `[data-softo-checkout]` | Meta, TikTok |
| `Purchase`         | an order was placed                    | **server** sends it from the order (`order.created`) | Meta, TikTok, GA4 |
| `Lead`             | a contact form was submitted           | yes, for `<form data-softo-lead>` (fields `email`, `phone`) | Meta, TikTok |

Platform names: Meta uses the names as written; TikTok `Pageview`, `CompletePayment` (Purchase), `SubmitForm` (Lead);
GA4 `page_view`, `view_item`, `add_to_cart`, `begin_checkout`, `purchase`, `generate_lead`. GTM gets every event in the
data layer as `softo.<Event>` with `event_id`, `softo_event` and an `ecommerce` object.

### Data

All fields are optional.

```ts
type TrackData = {
  eventId?: string      // /^[A-Za-z0-9_.:-]{6,100}$/ — only when you must share an ID with your own server
  value?: number        // in major units (12.5 = 12.50), not cents
  currency?: string     // ISO 4217, e.g. 'BDT'
  items?: { id: string; name?: string; price?: number; quantity?: number; variant?: string }[]
  orderId?: string      // Purchase: the order ID; the event ID becomes order_<orderId>
  email?: string        // Lead only: hashed (SHA-256) on the server, never given to a browser pixel
  phone?: string        // Lead only: completed with the shop's country code, then hashed
}
```

### Deduplication

- The bus makes one event ID per call (`ev_<time>_<random>`) and gives it to every pixel (`eventID` for Meta,
  `event_id` for TikTok, GA4 and GTM) and to the server copy.
- Purchase uses `order_<orderId>`, both from the order hook on the server and from a browser `softoTrack('Purchase',
  { orderId })`, so the two meet.
- The server queue is unique on (shop, platform, event name, event ID): a repeated event is stored once.

### Consent

With *Wait for the visitor's consent* on (default) and the shop's cookie banner on, GA4 and GTM load only after
*analytics* consent, Meta and TikTok only after *marketing* consent (`window.shopnexConsent`). Server copies are sent
only for events the browser reported with marketing consent, and only those events store the browser's identifiers.
Custom code can be held back the same way (`Runs: after … consent` in the editor).

### Identifiers the server copy carries

`_fbp`, `_fbc` (or one built from `fbclid`), `ttclid` (kept 30 days in `_softo_ttclid`), `_ttp`, `_ga`, the visitor's
IP and user agent, and the cart token, so the order's Purchase later carries the same identifiers. The storefront
forwards events through its own origin (`POST /shopnex/events`); nothing personal is put into the cached HTML.

### DOM events

- `shopnex:cart-add` — dispatched on `document` by `@shopnex/storefront-sdk` `addToCart`, detail
  `{ merchandiseId, quantity, line, cart }`. A theme that adds to the cart another way can dispatch it itself.
- `softo:track` — dispatched on `window` after every bus call, detail `{ event, eventId, data: { ...data, event_id }, ts }` (contact details removed), for
  other scripts that want to follow along.

### Markup hooks for themes and landing pages

- `data-softo-checkout` on any element that starts checkout.
- `<form data-softo-lead>` with inputs named `email` and/or `phone` (or `tel`).
- FAQ schema: mark each visible question with `data-faq-question` and its answer with `data-faq-answer` (in pairs, in
  order). The FAQPage JSON-LD is built from that visible text. `ks-bootshop`'s FAQ section already does this.
- `<script type="application/json" id="softo-page">` (added by the storefront) holds the product a page is about;
  landing pages that show one product can rely on the automatic ViewContent from product pages or call
  `softoTrack('ViewContent', …)` themselves.
