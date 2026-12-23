# Checkout, shipping and identity for Bangladesh (WS-4)

Branch `feat/ws4-checkout`. Covers SHOPIFY-PARITY-GAP.md WS-4 items 4–5: phone-first guest checkout, the
Bangladesh address model, shipping zones and rates, delivery estimates, phone OTP sign-in, duplicate-order
protection, and admin settings.

## What a buyer sees

The hosted checkout (`apps/admin-ui/src/screens/checkout/*`) is one page and takes its look from the shop's
branding, so the same flow serves all five themes. When the country is Bangladesh:

- **Contact:** the mobile number (01XXXXXXXXX, also accepted as +8801…, 8801…, or with spaces and dashes) is
  required. Email is optional.
- **Address:** searchable selects for district (which fills in the division), division, thana/upazila and area
  (with its postcode), then one line for house/road/landmark. Search works in English and Bangla. On mobile the
  options are 44 px touch targets, and the dataset loads lazily, so it isn't in the first bundle.
- **Shipping:** the zone for the picked district/thana, with its price, its delivery estimate ("Delivery in
  1–2 days") and "add ৳X more for free shipping" when a free-shipping threshold applies.
- **Duplicates:** if the same contact orders the same items within 10 minutes, checkout says the order was
  already placed (with its number) and offers "Place it again".
- **Language:** Bangla (`bn`) is added alongside en/fr/de/es.

Outside Bangladesh nothing changes: email is required, and city/ZIP/province work as before.

## Server pieces

| Piece | Where |
|---|---|
| BD mobile parsing (`bdMobile`, `bdMobileE164`, `placeholderEmail`, `isPlaceholderEmail`) | `modules/customers/src/phone.ts` (re-exported from `@shopnex/cart/bd`) |
| Address dataset and lookups (`bdDistricts`, `thanasOf`, `areasOf`, `searchBd`, `checkBdAddress`, `bdAddressFields`) | `modules/cart/src/bd/geo.ts`, data in `bd-geo.data.ts` |
| Zone matching and pricing (`matchZone`, `zonePrice`, `quoteAddress`, `deliveryEstimate`, `defaultBdZones`) | `modules/cart/src/bd/zones.ts` |
| Zone storage and quoting (`shipping_zones` table, `zoneService.quote`) | `modules/cart/src/shipping-zones.ts` |
| Contact rules (`checkoutService.buyerContact`) | `modules/cart/src/checkout.ts` |
| Duplicate protection | `checkout.ts` `placeOrder`: an `orderFingerprint` of shop + contact + items + address, stored on `carts.checkout_fingerprint`; a `pg_advisory_xact_lock` per fingerprint serialises concurrent attempts; a match within 10 minutes that isn't cancelled throws `DUPLICATE_ORDER` (data `orderNumber`) unless `allowDuplicate` is set |
| SMS sign-in | `modules/customers/src/phone-login.ts`; storefront `POST /storefront/customer/phone-code` and `POST /storefront/customer/phone-sign-in` |
| Admin | `/admin/shipping-zones` (list, create, `POST …/defaults`, update, delete); Settings → Shipping → "Bangladesh zones" card |

Phone-only buyers are filed under `p8801XXXXXXXXX@phone.invalid`, the same format the landing-page order form
already used. A buyer's orders therefore group under one customer, wherever they ordered from.

### Zone rules

- A thana match beats a district match, which beats the fallback zone ("every other Bangladesh address").
- The price is the first weight tier that fits the parcel (variant `weight_grams` × quantity), plus
  `extraPerKgCents` for each kg above the last tier. Without weights or tiers, it is the zone's base price.
- `freeAboveCents`: the subtotal from which shipping is free.
- Order of shipping options at checkout: carrier apps, then the matching zone, then the shop's flat rates.
  The zone's rate id is `zone:<zoneId>`; `placeOrder` re-quotes it and refuses a zone that doesn't cover the address.
- "Add Bangladesh defaults" creates Inside Dhaka (Dhaka city thanas, ৳60, 1–2 days), Dhaka sub-area (the rest of
  Dhaka district plus Gazipur and Narayanganj, ৳100, 2–3 days) and Outside Dhaka (fallback, ৳120, 3–5 days). Each has
  a 1 kg tier, then +৳15 (inside Dhaka) or +৳20 per extra kg. Merchants edit them freely.

## Overlaps with other workstreams

- **customer-emails** (merged into softochain): owns account pages, registration, password reset and the address
  book. WS-4 doesn't rebuild any of it. The address book's `CustomerAddress` gains an optional
  `bd {divisionId, districtId, thanaId, area}`, so saved addresses carry the same ids checkout uses. Phone OTP
  reuses `customer_login_codes` and `accountService` sessions, so a phone sign-in is an ordinary customer session.
- **SMS gateway (two hooks):** customers' `setOtpSender` (login codes) and email's `setSmsGateway` (order
  messages). Both ship disabled; without a sender, `requestPhoneCode` answers `CUSTOMER_LOGIN_UNAVAILABLE`. A real
  BD SMS adapter (SSL Wireless, BulkSMSBD, Alpha…) should register with both.
- **WS-2 BD payments:** the payment step is unchanged. Checkout still sends `paymentMethodId`, and bKash/Nagad
  methods plug in there. The order total already includes the zone shipping.
- **Landing pages:** `modules/landing/src/order.ts` already places orders through `checkoutService.placeOrder`,
  so contact rules and duplicate protection apply to it. To price by zone, its form should send `address.bd`
  (district/thana ids from `@shopnex/cart/bd`) and call `zoneService.quote` or the checkout options to show the
  price. Reusable APIs: `@shopnex/cart/bd` (dataset and search), `zoneService.quote`,
  `checkoutService.buyerContact`, and the storefront phone OTP routes. Not wired yet (see below).
- **WS-6 / catalog:** `product_variants.weight_grams` (migration 0071) is new here. If WS-6 adds its own weight
  column, keep this one.

## Migration

`modules/db/migrations/0071_ws4_checkout.sql`: the `shipping_zones` table, `product_variants.weight_grams`, and
`carts.checkout_fingerprint` / `completed_at`. Renumbered from 0070 after softochain added 0070_marketing; renumber again if a newer one lands first.

## Dataset

Divisions, districts, upazilas/thanas and post-office areas come from
[nuhil/bangladesh-geocode](https://github.com/nuhil/bangladesh-geocode) at commit `708b2db7`, MIT licensed,
© Nuhil Mehdy. The licence is at `docs/softochain/third-party/bangladesh-geocode-LICENSE`. Dhaka city thanas are
flagged as metro for the "Inside Dhaka" default.

## Not done / follow-ups

- No live SMS provider: OTP sign-in is a disabled stub until an adapter is registered.
- The landing order form doesn't send `address.bd` yet, so landing orders get flat rates rather than zones.
- No account-page UI for "sign in with phone" yet; the storefront routes exist.
- Variant weights have no admin field yet (the column exists; tiers fall back to the base price without it).
