# Storefront tracking events — `window.softoTrack`

The one way storefront code (themes, landing-page sections, custom code) reports a marketing event. The shop owner
connects GA4, Google Tag Manager, Meta Pixel + Conversions API and TikTok Pixel + Events API in
**Settings → Marketing and SEO**; every event sent through the bus reaches all of them, client side and (where turned
on) server side, with one shared event ID so each platform counts it once.

Code: `modules/marketing` (server), `templates/storefront/src/runtime/track.ts` (the bus, served as
`/shopnex/track.js`), `templates/storefront/src/core/marketing.ts` (adds it to pages).

## Calling it

```js
window.softoTrack(eventName, data) // returns the event ID used (string), or undefined for an unknown event
```

The head of every page with tracking on has a stub, so calls made before `/shopnex/track.js` loads are queued and
replayed. Always guard for pages without tracking:

```js
window.softoTrack?.('Lead', { email, phone })
```

## Events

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

## Data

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

## Deduplication

- The bus makes one event ID per call (`ev_<time>_<random>`) and gives it to every pixel (`eventID` for Meta,
  `event_id` for TikTok, GA4 and GTM) and to the server copy.
- Purchase uses `order_<orderId>`, both from the order hook on the server and from a browser `softoTrack('Purchase',
  { orderId })`, so the two meet.
- The server queue is unique on (shop, platform, event name, event ID): a repeated event is stored once.

## Consent

With *Wait for the visitor's consent* on (default) and the shop's cookie banner on, GA4 and GTM load only after
*analytics* consent, Meta and TikTok only after *marketing* consent (`window.shopnexConsent`). Server copies are sent
only for events the browser reported with marketing consent, and only those events store the browser's identifiers.
Custom code can be held back the same way (`Runs: after … consent` in the editor).

## Identifiers the server copy carries

`_fbp`, `_fbc` (or one built from `fbclid`), `ttclid` (kept 30 days in `_softo_ttclid`), `_ttp`, `_ga`, the visitor's
IP and user agent, and the cart token, so the order's Purchase later carries the same identifiers. The storefront
forwards events through its own origin (`POST /shopnex/events`); nothing personal is put into the cached HTML.

## DOM events

- `shopnex:cart-add` — dispatched on `document` by `@shopnex/storefront-sdk` `addToCart`, detail
  `{ merchandiseId, quantity, line, cart }`. A theme that adds to the cart another way can dispatch it itself.
- `softo:track` — dispatched after every bus call, detail `{ event, eventId, data }` (contact details removed), for
  other scripts that want to follow along.

## Markup hooks for themes and landing pages

- `data-softo-checkout` on any element that starts checkout.
- `<form data-softo-lead>` with inputs named `email` and/or `phone` (or `tel`).
- FAQ schema: mark each visible question with `data-faq-question` and its answer with `data-faq-answer` (in pairs, in
  order). The FAQPage JSON-LD is built from that visible text. `ks-bootshop`'s FAQ section already does this.
- `<script type="application/json" id="softo-page">` (added by the storefront) holds the product a page is about;
  landing pages that show one product can rely on the automatic ViewContent from product pages or call
  `softoTrack('ViewContent', …)` themselves.
