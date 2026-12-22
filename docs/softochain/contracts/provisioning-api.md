# Contract: ShopNex provisioning API (called by the FOSSBilling `Sites` module)

Status: v1, written 2026-12-17 by the S3/S4 engineer. Owner of the ShopNex side: the S2 engineer (module `softochain`).
If this file and the code disagree, fix the code or open a change to this file — do not diverge silently.

Base URL: `<shopnex_url>/api/softochain` (e.g. `https://app.softochain.com/api/softochain`). JSON in, JSON out, UTF-8.
The FOSSBilling module is the only caller. The shared secret lives in FOSSBilling settings and in the ShopNex `.env`
(`SOFTOCHAIN_SHARED_SECRET`); it is never in the repo.

## 1. Request signing (HMAC-SHA256)

Every request carries:

| Header | Value |
|---|---|
| `X-SC-Timestamp` | Unix seconds (UTC). ShopNex rejects if `abs(now - ts) > 300` |
| `X-SC-Nonce` | 32 hex chars, random per request. ShopNex remembers nonces for 10 minutes and rejects repeats (replay) |
| `X-SC-Key-Version` | `2`: the signature uses the derived API key below (L2, 2026-12-22) |
| `X-SC-Signature` | lowercase hex of `HMAC_SHA256(api_key, canonical)` |
| `Content-Type` | `application/json` (for requests with a body) |
| `Idempotency-Key` | Required on every `POST`/`DELETE`; a repeat with the same key returns the first response (24 h) |

```
canonical = timestamp + "\n" + nonce + "\n" + METHOD + "\n" + path + "\n" + sha256_hex(body)
```

- `METHOD` upper case. `path` = the path **including** `/api/softochain` and the query string exactly as sent,
  e.g. `/api/softochain/shops/shp_123/suspend`. `body` = the raw bytes sent (empty string for GET/DELETE with no body;
  `sha256_hex("")` is `e3b0c442...b855`).
- Compare signatures in constant time. Return `401 {"error":{"code":"bad_signature"}}` with no detail on failure.

### Derived keys and secret rotation (L2, 2026-12-22)

The shared secret is never used as an HMAC key directly. Each purpose gets its own key:

```
key(purpose) = HKDF_SHA256(ikm = secret, salt = "softochain-key-derivation", info = "softochain/<purpose>/v1", length = 32)
api_key = key("api")   sso_key = key("sso")
```
(PHP `hash_hkdf('sha256', $secret, 32, 'softochain/api/v1', 'softochain-key-derivation')`, Node `hkdfSync`.)

- `X-SC-Key-Version: 2` → ShopNex checks only derived API keys. Any other value → `bad_signature`.
- No `X-SC-Key-Version` header (a module older than L2) → ShopNex checks the raw secret, logs a warning for each such
  request, and refuses it once `SOFTOCHAIN_LEGACY_SIGNATURES=off`. Turn that on after every FOSSBilling install sends v2.
- Rotation: set the new secret as `SOFTOCHAIN_SHARED_SECRET_NEXT` in ShopNex (both secrets are accepted), then put the
  new secret in the FOSSBilling settings, then move it to `SOFTOCHAIN_SHARED_SECRET` and remove `_NEXT`.

### Test vector

A ShopNex implementation must reproduce this exactly (checked with Node `crypto` and PHP `hash_hmac`/`hash_hkdf`):

```
secret     = test-secret
timestamp  = 1760000000
nonce      = 00112233445566778899aabbccddeeff
method     = POST
path       = /api/softochain/shops
body       = {"a":1}
sha256(body)= 015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862
api_key    = d4487b28b08366787d22b89e9e02b67f91568b7f4040aaf3a65c67a6f0b680e5
signature  = 3255389adabc9bebff9ba4ac4bcc8d1f39d70836dbb16d3f37cadf8e53acfa72   (v2, X-SC-Key-Version: 2)
legacy     = 014c74e9620b3a3f182da8bf99deca9f7310b0ba8d267a47cc462ecf30b43406   (raw secret, no version header)
```

The module sends a POST with no fields as the body `{}`, and a GET/DELETE with no body as the empty string.

## 2. Errors

```json
{ "error": { "code": "validation_failed", "message": "human readable, English", "fields": { "email": "invalid" } } }
```

| HTTP | code | Meaning | Module behaviour |
|---|---|---|---|
| 400 | `validation_failed` | bad input | surface a friendly message to the customer |
| 401 | `bad_signature` / `stale_timestamp` / `replayed_nonce` | auth | log, alert admin, never retry blindly |
| 404 | `not_found` | unknown shop | mark project `deleted` only for `terminate` |
| 409 | `conflict` | e.g. slug taken, wrong state | surface |
| 422 | `limit_reached` | plan limit (products/domains/ai) | show limit message |
| 429 | `rate_limited` | | retry later |
| 5xx / timeout | `unavailable` | ShopNex down | order/cron hooks log + queue for retry; customer calls show "try again in a minute" |

Timeouts: connect 5 s, total 15 s. The module never blocks a FOSSBilling order or cron job on ShopNex (see Sites module §Events).

## 3. Shop object

```json
{
  "shop_id": "shp_01HZ...",
  "slug": "p10234",
  "kind": "store | business | portfolio | wordpress",
  "category": "ecommerce | business | portfolio | blog | restaurant | education | nonprofit | other",
  "features": { "ecommerce": { "enabled": true, "source": "category | owner | platform", "locked": false } },
  "name": "Rong Bazar",
  "status": "trial | active | suspended | expired | deleted",
  "plan": "none | business | store | store_pro",
  "preview_url": "https://p10234.softochain.site",
  "live_url": "https://rongbazar.softochain.site",
  "trial_ends_at": "2026-12-18T10:00:00Z",
  "domains": [ { "domain": "rongbazar.com", "status": "pending | verified | failed", "verified_at": null } ],
  "created_at": "2026-12-17T10:00:00Z"
}
```

`category` and `features` are always present. `features.ecommerce.enabled` is what is on right now; `source` says who decided
(`platform` override > `owner` toggle > `category` default: ecommerce is on only for category `ecommerce`); `locked` is true
when a platform override stops the owner changing it.

`status` maps to the module's project status: `trial → preview`, `active → live`, `suspended`, `expired`, `deleted`.
`live_url` is `null` until the shop is active.

## 4. Endpoints

All paths below are relative to `/api/softochain`.

### POST `/shops` — create a preview shop
```json
{
  "project_no": 10234,
  "kind": "store",
  "category": "ecommerce",
  "name": "Rong Bazar",
  "prompt": "free text the customer typed (max 2000 chars)",
  "language": "bn",
  "currency": "BDT",
  "trial_hours": 24,
  "owner": { "ref": "fb_client_17", "email": "a@b.com", "name": "Customer Name" }
}
```
`category` is optional. When absent it is derived from `kind` (`store` -> `ecommerce`, `wordpress` -> `other`, others as is). An unknown
value is `400 validation_failed` with `category: invalid`. One shared admin serves every category; for any category other than
`ecommerce` the ecommerce features are off: hidden from the admin nav, admin API answers `403 feature_disabled`, storefront
ecommerce routes answer `404`.

`owner` is `null` for guest builds (no account yet); `claim` below attaches it later.
`201` → shop object (status `trial`, slug = `p<project_no>`). `409` if `project_no` already has a shop (idempotent
repeat with the same key returns the first response).

### GET `/shops/{shop_id}` → shop object
### GET `/shops/by-project/{project_no}` → shop object, or `404 not_found` when no shop has this project number
Added 2026-12-22 (M3). FOSSBilling uses it to reconcile a create whose answer it never got (timeout, lost response): ten
minutes later it looks the number up and deletes the shop when it is still a preview (`DELETE /shops/{shop_id}`); a shop in
any other status is left alone and reported to staff. It also links a paid project that has no shop id to its shop.
### POST `/shops/{shop_id}/claim` — attach a guest shop to an owner
Body `{ "owner": { "ref", "email", "name" } }` → shop object.

### POST `/shops/{shop_id}/activate` — payment received, go live
```json
{ "plan": "business", "order_id": 5521, "slug": "rongbazar", "custom_domain": null }
```
`slug` optional (free subdomain name, `[a-z0-9-]{3,40}`); default keeps `p<project_no>`. → shop object, status `active`.

### POST `/shops/{shop_id}/suspend` → shop object (status `suspended`; storefront shows the friendly "renew" page, data kept)
### POST `/shops/{shop_id}/unsuspend` → shop object (status `active`)
### POST `/shops/{shop_id}/terminate` → shop object (status `deleted`; data purged after 30 days by ShopNex)
### POST `/shops/{shop_id}/restore` → shop object — undo a termination (FOSSBilling order uncancelled). Status becomes `active` if the shop was ever activated, else `trial` (or `expired` once the trial is over); the purge is cancelled. A shop that is not `deleted` is returned unchanged; a purged shop is `404 not_found`. Tokens revoked at termination stay revoked.
### POST `/shops/{shop_id}/plan` — change plan
`{ "plan": "store_pro" }` → shop object.
### POST `/shops/{shop_id}/extend-preview`
`{ "hours": 168 }` (1–720) → shop object with a new `trial_ends_at`.

### POST `/shops/{shop_id}/features` — platform override of a feature
`{ "feature": "ecommerce", "enabled": true | false | null }` (Idempotency-Key required) → shop object. `true`/`false` forces the
feature on/off and locks it against the owner; `null` releases the override so the owner (or the category default) decides again.
Turning a feature off hides it and never deletes data; turning it on restores it. `400` for an unknown feature or a non-boolean,
`404` for an unknown shop. The owner's own toggle lives in the shop admin (Settings → Features), not in this API.

### POST `/shops/{shop_id}/domains` — attach a domain
`{ "domain": "rongbazar.com" }` →
```json
{ "domain": "rongbazar.com", "status": "pending",
  "records": [ { "type": "A", "name": "@", "value": "203.0.113.10" },
               { "type": "TXT", "name": "_shopnex-challenge", "value": "abc123" } ] }
```
### GET `/shops/{shop_id}/domains/{domain}` → same shape with current `status`.
### DELETE `/shops/{shop_id}/domains/{domain}` → `{ "ok": true }`

### GET `/shops/{shop_id}/usage?days=7`
```json
{ "ai_builds_today": 2, "ai_builds_limit": 5, "ai_edits_today": 11, "ai_edits_limit": 20,
  "visitors_7d": 140, "orders_7d": 3, "ai_input_tokens_today": 5400, "ai_output_tokens_today": 2100,
  "history": [ { "day": "2026-12-17", "ai_builds": 2, "ai_edits": 11, "ai_input_tokens": 5400, "ai_output_tokens": 2100 } ] }
```
Every AI run in the shop counts (H5, 2026-12-22): it is reserved before the model is called (refused with
`limit_reached` at the plan's daily cap), given back if the call fails, and its tokens are added after it answers.

### DELETE `/shops/{shop_id}` — delete a preview (only allowed in status `trial`/`expired`; `409` otherwise) → `{ "ok": true }`

### GET `/health` → `{ "ok": true, "version": "..." }` (signed too; used by the admin "test connection" button)

## 5. Single sign-on (no round trip)

The module signs a one-time token locally; ShopNex verifies it at `GET /api/sso/fossbilling?token=<token>&next=<path>`.

```
token   = base64url(payload_json) + "." + base64url(HMAC_SHA256(sso_key, base64url(payload_json)))
payload = { "shop_id": "shp_..", "ref": "fb_client_17", "email": "a@b.com", "name": "..", "role": "owner", "iat": 1760000000, "exp": 1760000060, "jti": "<32 hex>" }
```
`exp - iat = 60`. ShopNex stores `jti` until `exp` and refuses a second use. `next` must be a relative path under
`/builder/<slug>` or `/admin`. `sso_key` is the derived SSO key from §1, so a
signed API request can never be replayed as an SSO token or the other way round. A token signed with the raw secret
(older module) is accepted with a warning until `SOFTOCHAIN_LEGACY_SIGNATURES=off`.

Identity (C1, 2026-12-22): ShopNex binds each FOSSBilling client `ref` to exactly one user (`softochain_identities`) the
first time it sees the ref, and from then on signs in only that user. It never picks an existing user by email: an
email that already belongs to a ShopNex user not bound to the ref is refused (SSO: closed page; create/claim: 409). A
token whose `ref` differs from the shop's `owner_ref` is refused. A token without `ref` (older module) is accepted only
for an owned shop and only with the bound owner's email.

## 6. What FOSSBilling stores vs ShopNex stores

FOSSBilling (`sites_project`) is the source of truth for ownership, orders and billing status. ShopNex is the source of
truth for content and usage. The module never trusts a `shop_id` from the browser: it always loads the project by id +
session client id and uses its own stored `shopnex_shop_id`.

> Note (2026-12-17): the TXT record `value` is the raw verification token (no `sc-verify=` prefix), because the tenancy
> domain service compares the DNS answer with the bare token. The `name` is relative to the customer's zone.

## 7. Custom domains on the server (nginx) — added 2026-12-17

- **Serving**: HestiaCP's nginx on the host, one server block per verified custom domain (`deploy/nginx/`). Caddy is not used.
- **Same host for shop and admin**: after verification the shop is at `https://<domain>/` and its admin at
  `https://<domain>/site-admin`. `/site-admin` is an nginx alias that redirects to `/admin` on the same host (the admin app is
  built with `/admin` paths; a different prefix would need changes across the whole admin UI). nginx passes the visitor's `Host`
  and sets `X-Forwarded-Host` to it, so tenancy resolves the shop from the host (`resolveStorefrontShop`, covered by tests).
- **Events "domain verified" / "domain removed"**: no push call. The host runs `softosites-sync-domains.sh` (systemd timer, every
  minute), which calls `GET /api/tls/domains` and reconciles nginx: issue certificate + write block for each listed domain, remove
  blocks (and certificates) of domains no longer listed. A domain becomes `verified` when the customer's DNS proof is found (the
  `domains/{domain}` status call or the verifier); it disappears from the list on `DELETE /shops/{id}/domains/{domain}`, when the
  shop is terminated (`deleted`), or when the shop is deleted. A suspended or expired shop stays listed with `"status":"suspended"`
  and its block gets `X-Robots-Tag: noindex`.
- `GET /api/tls/domains?token=<TLS_ASK_TOKEN>` (or header `x-sync-token`) -> `{"domains":[{"domain":"rongbazar.com","shop_id":"shp_…","status":"live|suspended"}]}`,
  sorted, `Cache-Control: no-store`. `503` when `TLS_ASK_TOKEN` is not set (no token, no list), `401` on a wrong token. It is meant
  for loopback (`127.0.0.1:3001`); nginx answers `404` for `/api/tls/` and `/api/softochain/` on shop and customer hosts.
  On the platform host, `/api/softochain/` is open only to `PROVISION_ALLOW_IPS` (loopback and the server's own IP; `403`
  otherwise), a second layer behind the HMAC signature.
- `GET /api/tls/allowed?domain=` (Caddy on-demand TLS) still exists for the optional Caddy setup.
- The A record to show customers is the server's public IP (`SOFTOCHAIN_SERVER_IP`, 156.67.26.202 for the existing server); the
  TXT record is unchanged (section 4, domains).
