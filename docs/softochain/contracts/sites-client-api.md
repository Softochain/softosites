# Contract: FOSSBilling `sites` module API used by the SPA

Status: v1, 2026-12-17. Shared by the S3 engineer (PHP, `integrations/fossbilling/Sites`) and the S4 engineer
(SvelteKit, `fb.ts` + `lib/mock/fb`). Calls go through the existing `fb.call(role, 'sites', method, params)` →
`POST /api/<role>/sites/<method>` with the CSRF header, as every other module. Responses are `{ result, error }`.

## 0. Feature flag — no change to the live `spa` module

The boot response is built by the live `Spa` module, which this work does not edit. Instead:

- `client/sites/flag` → `{ "enabled": boolean, "new_until": "2027-01-16" | null }`. `enabled` is true only when the
  global setting `sites_enabled` is on, ShopNex URL and secret are set, **and** the logged-in client id is allowed by the
  rollout: setting `rollout = allowlist` (the default) needs the client id in the allowlist (an empty allowlist means
  nobody); `rollout = everyone` lets every client in. With `sites_enabled` off it is always false.
- `guest/sites/flag` → `{ "public_build": boolean }` — true only when `sites_enabled` and `sites_public_build` are on.
- If the module is not installed, FOSSBilling answers with an API error; the SPA treats **any error as `enabled:false`**
  and shows nothing. If a later `Spa` boot ever returns `sites_enabled`, the SPA uses it and skips the flag call.
- Every other endpoint re-checks the flag server-side and errors with `Sites is not available` (code 7101) when off.

## 1. Types

```ts
type SiteKind = 'store' | 'business' | 'portfolio' | 'wordpress';
type SiteStatus = 'preview' | 'live' | 'suspended' | 'expired' | 'deleted';
type SitePlanKey = 'business' | 'store' | 'store_pro';

interface SiteProject {
  id: number;                  // sites_project.id (use in URLs: /client/sites/<id>)
  project_no: number;          // 10234 -> p10234
  name: string;
  kind: SiteKind;
  status: SiteStatus;
  preview_url: string | null;  // https://p10234.<ROOT>
  live_url: string | null;
  domain: string | null;       // attached custom domain
  domain_status: 'none' | 'pending' | 'verified' | 'failed';
  plan: SitePlanKey | null;
  order_id: number | null;
  preview_expires_at: string | null; // ISO-8601 UTC
  hours_left: number | null;   // whole hours, null unless status === 'preview'
  thumbnail_url: string | null;
  created_at: string;
  updated_at: string;
}

interface SitePlan {
  key: SitePlanKey;
  product_id: number;          // FOSSBilling product to add to the cart
  name: string;
  description: string;
  price: number;               // yearly price in the client's currency (taken from the product; null-safe)
  currency: string;            // 'BDT'
  period: '1Y';
  features: string[];
}

interface SiteUsage {
  ai_builds_today: number; ai_builds_limit: number | null;
  ai_edits_today: number;  ai_edits_limit: number | null;
  visitors_7d: number | null; orders_7d: number | null;
  history: { day: string; ai_builds: number; ai_edits: number }[];
}

interface DnsRecord { type: 'A' | 'CNAME' | 'TXT'; name: string; value: string }
```

## 2. Client API (`/api/client/sites/*`, login required)

| Method | Params | Result |
|---|---|---|
| `flag` | — | `{ enabled, new_until }` |
| `get_list` | — | `{ list: SiteProject[] }` |
| `get` | `{ id }` | `SiteProject` |
| `plans` | — | `{ list: SitePlan[] }` |
| `create_preview` | `{ kind, name?, prompt, language?: 'bn'\|'en' }` | `SiteProject` (status `preview`) |
| `sso_link` | `{ id, target?: 'builder'\|'admin' }` | `{ url, expires_in: 60 }` (open in a new tab) |
| `domain_check` | `{ domain }` | `{ domain, own: boolean, registered: boolean, available: boolean, price: number\|null }` (`registered = !available`; `own = registered`: a registered domain can be connected as the customer's own; `price` only when available) |
| `domain_attach` | `{ id, domain }` | `{ domain, status, records: DnsRecord[] }` (own domain) |
| `domain_status` | `{ id }` | `{ domain, status, records: DnsRecord[] }` |
| `usage` | `{ id }` | `SiteUsage` |
| `build_status` | `{ id }` | `{ status: 'queued'\|'running'\|'succeeded'\|'fallback'\|'failed'\|'none', updated_at: string\|null }`: the AI site build of the preview; poll every few seconds while queued/running |
| `build_retry` | `{ id }` | same as `build_status`: runs a `failed` build again (anything else is left alone) |
| `rename` | `{ id, name }` | `SiteProject` |
| `delete_preview` | `{ id }` | `{ ok: true }` (only status `preview`/`expired`) |
| `claim` | `{ claim_token }` | `SiteProject` (attach a guest preview after login) |

Go live uses the **existing cart**: the SPA adds the plan product with `sites_project_id` in the item config
(`cart/add_item` with `id: product_id`, `sites_project_id: <id>`); checkout/PiPra unchanged. When the order is
activated the module's event hook makes the site live.

## 3. Guest API (`/api/guest/sites/*`)

| Method | Params | Result |
|---|---|---|
| `flag` | — | `{ public_build }` |
| `plans` | — | `{ list: SitePlan[] }` |
| `create_preview` | `{ kind, prompt, language?, turnstile_token }` | `{ project_no, preview_url, hours_left, claim_token }` |

Guest previews have no owner; `claim_token` (returned once, kept in `sessionStorage` only for the current tab to hand
to `client/sites/claim` after login) attaches it to the account. Rate limit: 3 previews per IP per day.

## 4. Errors

Normal FOSSBilling `{ error: { message, code } }`. Customer-safe messages only, no stack/URLs. Codes:
`7101` feature off · `7102` not found / not yours · `7103` ShopNex unavailable ("try again in a minute") ·
`7104` limit reached · `7105` validation · `7106` bad state (e.g. delete a live site) · `7107` turnstile failed.
