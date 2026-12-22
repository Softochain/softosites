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
