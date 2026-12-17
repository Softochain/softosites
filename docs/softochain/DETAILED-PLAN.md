# SoftoSites — detailed build plan (customer dashboard, builder, WordPress, safe rollout)

Written 2026-12-17. Companion to `PLAN.md` (what and why). This file says exactly **how**, screen by screen, and how
we ship without breaking the live business.

## 0. The live system today (checked on the server and in the source, 2026-12-17)

| Fact | Value |
|---|---|
| Billing | FOSSBilling **0.8.9**, `https://softochain.com/`, docroot `/home/softoboss/web/billing.softochain.com/public_html`, Hestia 1.10.10 on 156.67.26.202 |
| Customers | 44 client accounts, 42 orders (20 active, 22 pending_setup) — real people, real money |
| Customer front end | SvelteKit static SPA served from `public_html/spa` (nginx `nginx.ssl.conf_spa`). Source: `K:\softochain-storefront\web` (repo `syedsohanahmed/softochain-storefront`) |
| Client area routes | `/client` (home), `projects`, `licenses`, `services`, `servers`, `domains`, `invoices`, `support`, `wallet`, `ai-access`, `profile`, `onboarding`, `reseller`, `custom-services` |
| Sidebar | `web/src/lib/components/AccountPortalSidebar.svelte` |
| API pattern | SPA calls FOSSBilling module APIs through `web/src/lib/fb.ts` (CSRF, timeout, mock mode). Each feature = a FOSSBilling module with `Api/Client.php`, `Api/Admin.php`, `Service.php` (example: `modules/Compute`, event hooks `onAfterClientOrderCreate`, `onAfterAdminInvoicePaymentReceived`, `onAfterAdminOrderActivate`) |
| Custom modules already live | Spa, Compute, Project, Jointlypress, Servicelicense, Serviceapikey, Whatsapp, Mcp, Seo, Notify, … |
| Payments | PiPra mobile wallets only (bKash/Nagad/Rocket/Upay personal) |
| **Risk found** | `K:\softochain-storefront` has **259 uncommitted changes**, and the live `spa/` has many hand-made backups (`spa.prev-*`, `spa.bak-*`). The local source may not equal what is live. **Before any SPA change: commit/branch the current tree, build it, and diff the build against live `spa/`** (task S0). |

### Deployment addendum (2026-12-17, owner decision): nginx + Podman on the existing server

- Proxy: **HestiaCP's nginx** (not Caddy). ShopNex runs in Podman with `PROXY=none`, admin on `127.0.0.1:3001`, storefront on `127.0.0.1:4321`.
- Platform host `aisitebuilder.softochain.com` = admin dashboard + shop subdomains (`p10234.aisitebuilder.softochain.com`, `<name>.aisitebuilder.softochain.com`).
- Customer's own domain: added in the Sites module (Domain tab) -> DNS records shown -> verified -> served at `customer.com`; shop admin at `customer.com/site-admin`.
- Events: "domain verified / removed" reach the host by **pull**, not push (the container cannot run host commands): a systemd timer runs `softosites-sync-domains.sh` every minute, which reads `GET /api/tls/domains` and adds/removes server blocks. Worst-case delay about 1 minute plus certificate issuing (seconds).
- Everything for this lives in `deploy/nginx/` (see its README). Not yet run on the server: staging first, as in section 4.

## 1. Customer journeys (what the customer sees)

### J1 — New visitor, no account
1. `softochain.com/build` (new public page, Bangla first). One box: "আপনার বিজনেসের কথা লিখুন বা বলুন". Chips: Online shop,
   Company, Portfolio, Restaurant, Doctor, Coaching. Voice button. Optional: logo upload.
2. Press **বানান** → live steps list (reading → business type → layout → colours → sections) → preview on the right
   (phone/desktop toggle). Name, area and phone asked in the chat while it builds. Turnstile check before the AI call.
3. Preview gets a project number: `https://p10234.<ROOT>`, live for 24 h (owner may change to 7/14 days).
4. **Save / keep it** → existing login/register modal (`authModal.svelte.ts`, Google login works). The project is
   attached to the new account. Customer lands in `/client/sites/10234`.

### J2 — Existing customer
`/client` home shows a new card "Website বানান AI দিয়ে" (only when the feature flag is on for them) →
`/client/sites/new` → same builder as J1, already logged in.

### J3 — Go live
`/client/sites/[id]` → **Go live** → choose plan (Business Site / Store / Store Pro) and domain:
- Buy a new domain (existing domain search component, `lib/components/domains`) → auto-connect.
- Use own domain → show the two DNS records with copy buttons + live "checking…" status.
- Or free subdomain `<name>.<ROOT>`.
→ existing cart + checkout + PiPra payment → on payment the site switches from preview to live; SSL is automatic.

### J4 — Manage
`/client/sites/[id]` has: **Edit with AI** (opens the builder), **Products & orders** (opens the shop admin with
single sign-on, no second password), domain, plan and renewal, AI credits left today, and the visitor/order count.
Unpaid renewal → site suspended with a friendly "renew" page, data kept 30 days.

### J5 — WordPress hosting customer
`/client/services/[id]` for a hosting order gets a card **"AI দিয়ে WordPress সাইট বানান"**: one click installs WordPress
(existing Hestia flow) with our plugin, then opens `wp-admin` on the plugin wizard. For existing WordPress sites:
a "Add AI builder to my site" button (installs the plugin by wp-cli) — never automatic for existing sites.

## 2. Screens (customer dashboard, SvelteKit, same design tokens as today)

| Route | Content | Data (FOSSBilling module `sites`) |
|---|---|---|
| Sidebar item **Websites** (icon: globe-sparkle, "New" badge for 30 days) | between Projects and Licenses | `boot` flag `sites_enabled` |
| `/client/sites` | Cards: thumbnail, name, status chip (Preview · 18h left / Live / Suspended / Expired), URL, buttons Edit / Go live. Empty state with the prompt box. | `client/sites/get_list` |
| `/client/sites/new` | Prompt box, chips, voice, logo upload, type picker (Store / Business / Portfolio / WordPress) | `client/sites/create_preview` |
| `/client/sites/[id]` | Tabs: **Overview** (preview frame, status, countdown, Go live), **Domain**, **Plan & billing** (links to existing invoices), **AI credits**, **Settings** (rename, delete preview) | `get`, `sso_link`, `domain_*`, `usage` |
| `/client/sites/[id]/go-live` | Plan cards in BDT, domain step (3 options), summary → existing cart | `plans`, `cart/add` with `sites_project_id` |
| `/build` (public) | J1 builder entry | `guest/sites/create_preview` (rate limited, Turnstile) |

Builder screen itself (chat + live preview + click-to-edit) runs on the ShopNex side at `app.softochain.com/builder/<shop>`
and is opened by a signed one-time link. A slim top bar "← SoftoChain dashboard" returns the customer. Not an iframe
(cross-site cookies break login).

UX rules: Bangla first with English toggle (existing i18n), every action ≤ 3 clicks from `/client`, mobile first
(most customers are on phones), status always in words + colour, no technical words (no "tenant", "DNS TXT" → "domain
connect code"), each error tells what to do next.

## 3. Back end pieces

### 3.1 FOSSBilling module `Sites` (new, `modules/Sites`, no core edits)
- Tables (created in `install()`, dropped only on explicit uninstall): `sites_project` (id, client_id, project_no
  unique, kind store|business|portfolio|wordpress, shopnex_shop_id, status preview|live|suspended|expired|deleted,
  preview_expires_at, order_id, domain, created_at, updated_at), `sites_usage` (project_id, day, ai_builds, ai_edits).
- Client API: `get_list`, `get`, `create_preview`, `sso_link`, `domain_check`, `domain_attach`, `usage`, `delete_preview`.
- Guest API: `create_preview` (rate limit per IP, Turnstile), `claim` (attach a guest preview after login).
- Admin API + admin page: list, suspend/unsuspend, extend preview, set client allowlist, settings (ShopNex URL, shared
  secret stored in FOSSBilling settings, never in the repo).
- Events: `onAfterAdminOrderActivate` → make live; `onAfterAdminOrderSuspend/Unsuspend/Cancel` → call ShopNex;
  cron hook → expire previews. Every hook wrapped in try/catch + log so a ShopNex outage can never break FOSSBilling
  order or cron processing.
- Products: 3 new products of type `custom` with config `sites_plan=business|store|store_pro`. Existing products untouched.

### 3.2 ShopNex side (fork `Softochain/softosites`) — as in PLAN.md A1–A8, C1–C5, D2–D4
Provisioning API `POST /api/softochain/shops` (HMAC-signed by the Sites module), SSO `GET /api/sso/fossbilling?token=`,
status endpoint, plan limits, preview expiry, on-demand TLS ask endpoint, builder page.

### 3.3 WordPress plugin (PLAN.md §5.2, E1–E6)

## 4. Not breaking the live site (hard rules)

1. **Additive only.** New module, new tables, new routes, new products. No edits to FOSSBilling core, existing modules,
   existing tables or existing products. Shared files touched in the SPA are limited to: sidebar (one new item), client
   home (one new card), router config. Each such edit is listed in `docs/softochain/PATCHES.md`.
2. **Feature flag + allowlist.** `sites_enabled` is off by default; on for an allowlist of client ids (owner's test
   account first), then 5 beta customers, then everyone. Flag off = the dashboard looks exactly like today.
3. **Staging first.** `staging.softochain.com` (separate Hestia web domain + copy of the billing DB with emails
   disabled and gateways in test mode) and a staging ShopNex. Every change passes there first.
4. **SPA deploy = atomic swap.** Build into `spa.next/`, run smoke tests against it, then `mv spa spa.prev-<date>` +
   `mv spa.next spa`. Rollback is one `mv` back (< 10 s). Clean up the 20+ old `spa.*` copies only after the owner agrees.
5. **Module deploy.** Copy module, `php -l` every file, activate in admin (creates tables), flag still off. Rollback =
   deactivate (tables stay, nothing else references them).
6. **Backups before each deploy:** `mysqldump softoboss_fossbilling` + tar of `spa/` and `modules/`, kept 14 days.
7. **Regression smoke (before and after each deploy, must be identical):** home, pricing, domain search, login,
   register, client home, services, invoices, pay an invoice page (no payment), cart add/remove, support ticket list,
   admin login. Playwright script in `K:\softochain-storefront\tests` (extend existing).
8. **Deploy window:** 02:00–05:00 Bangladesh time. Watch error log 30 min after.
9. **ShopNex runs on its own VPS**, so its load or bugs never slow the billing server. Hestia WordPress patch affects
   only new WordPress installs.

## 5. Build order (each step: code → tests → local run → staging → owner sees it → live behind flag)

| Step | Work | Done when |
|---|---|---|
| S0 | Reconcile storefront source with live `spa/` (branch, build, diff) | Diff report; local build == live, or the differences are listed |
| S1 | ShopNex local multi-tenant run (PLAN Phase 1) | 2 shops, COD order, BDT/Bangla, isolation; test report |
| S2 | ShopNex A1–A6 (status/trial, project-no slug, limits, SSO, provisioning API, on-demand TLS) | unit + e2e tests green |
| S3 | FOSSBilling `Sites` module + tests (against a local FOSSBilling 0.8.9 in Docker) | API + events tested; ShopNex outage simulated |
| S4 | SPA screens §2 in mock mode, then against local module | `npm run check` + build green; screenshots phone/desktop, Bangla/English |
| S5 | Builder C1/C2/C3 (section library, presets, AI patch) | one-line → site < 30 s; edit < 5 s |
| S6 | B1 PiPra, B2 COD + zones | test payment on staging |
| S7 | Staging end-to-end J1–J4 | Playwright passes; owner clicks through |
| S8 | Live behind flag (owner account only) → beta → all | smoke identical before/after |
| S9 | WordPress plugin E1–E5 | new WP on staging opens the wizard and builds a site |

Steps S1–S5 need no owner input. S7–S8 need: root domain + Cloudflare, ShopNex VPS, AI API key, prices.
