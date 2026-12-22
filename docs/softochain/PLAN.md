# SoftoSites — AI Website + Store Builder on SoftoChain

Working name: **SoftoSites** (can be renamed). Owner: SoftoChain. Base: fork of ShopNex v0.19.0 (MIT).
Repo: https://github.com/Softochain/softosites — branch `softochain` (our work), `main` (mirror of upstream).
Local: `K:\SoftoSites`. Plan written 2026-12-16 from reading the ShopNex code at tag v0.19.0.

---

> Step-by-step build, customer dashboard screens and live-safety rules: see `DETAILED-PLAN.md`.

## 1. What we are building

One product, sold from the SoftoChain customer dashboard with the same login:

- **Online store** (ecommerce) and **Business / portfolio site** (no cart), both on one engine.
- **AI builder**: chat on the left, live preview on the right (like Lovable). The customer describes the business,
  uploads logo, photos and info; AI picks a theme and sections, fills text, colours and images. Edits by chat.
- **One common admin** for every site: products, orders, pages, menus, theme editor, settings.
- **24-hour free preview** on our domain with a project-number URL. Buy a plan to keep it live.
- **Custom domain**: bought from SoftoChain (auto-connected) or brought from elsewhere (DNS verify). Auto SSL.
- Billing, plans, renewals, suspension: **FOSSBilling + PiPra** (bKash, Nagad, Rocket, Upay), as today.

## 2. URLs

> **Deployment decision 2026-12-17 (owner): nginx, not Caddy, and the existing server.** SoftoSites runs in Podman on the
> HestiaCP server (156.67.26.202) behind HestiaCP's nginx. The admin dashboard and every shop live under
> **`aisitebuilder.softochain.com`** (`APP_URL` and `ROOT_DOMAIN` both set to it; wildcard certificate by DNS-01). A customer
> adds their own domain in the Sites module; after DNS verification the shop is served at `customerdomain.com` and its admin at
> `customerdomain.com/site-admin` (same host; an alias for `/admin`). All of it is in `deploy/nginx/` (README there). Wherever
> this plan says `app.softochain.com`, `<ROOT>` or Caddy below, read `aisitebuilder.softochain.com` and nginx. Caddy files stay
> in `deploy/` as optional and unused.

`<ROOT>` = a separate root domain for customer sites, **to be bought** (proposal: `softochain.site`). Keeping
customer sites off `softochain.com` protects the main domain if someone builds a scam page on a free preview.

| URL | What | Runs on |
|---|---|---|
| `softochain.com` | Marketing site, pricing, "Build your site free" | existing Hestia server |
| `billing.softochain.com` (current client area) | Customer dashboard: login, buy plan/domain, "Open builder" | FOSSBilling, existing server |
| `pay.softochain.com` | PiPra payments | existing server |
| `app.softochain.com` | Admin + AI builder + hosted checkout + API (`/admin`, `/api`, `/checkout`) | new VPS (ShopNex) |
| `app.softochain.com/admin` (super-admin role) | Our platform admin: all shops, users, impersonate | new VPS |
| `p<project-no>.<ROOT>` e.g. `p10234.softochain.site` | 24-hour free preview | new VPS |
| `<name>.<ROOT>` e.g. `rongbazar.softochain.site` | Free permanent subdomain on a paid plan | new VPS |
| `www.customer.com` | Customer's own domain | new VPS (on-demand SSL) |
| `staging.softochain.site` / `app-staging.softochain.com` | Staging, every change tested here first | new VPS (separate compose) |

## 3. Architecture

```
Customer ──login──► FOSSBilling (billing.softochain.com)
                      │  buy plan / domain ──► PiPra (bKash/Nagad)
                      │  order active ──► [FOSSBilling "SoftoSites" server module] ──► ShopNex provisioning API
                      │  "Open builder" ──► signed 60-second SSO link ──► app.softochain.com (auto login)
                      │  domain bought ──► Spaceship API sets DNS ──► ShopNex domain added + verified
                      ▼
                  ShopNex (fork) on new VPS, Docker Compose
                    ├─ nginx (HestiaCP, on the host): wildcard *.aisitebuilder.softochain.com (DNS-01) + one certificate/server block per verified custom domain (deploy/nginx)
                    ├─ admin-ui (React/TanStack) : admin, AI builder app page, checkout, API
                    ├─ storefront (Astro + Liquid themes): every shop, chosen by host name
                    ├─ PostgreSQL (all shops, every row keyed by shop_id)
                    └─ our apps: PiPra payments, BD couriers, AI builder service
```

### Verified in the ShopNex code (v0.19.0)

| Need | What exists | File |
|---|---|---|
| Many shops, one install | `TENANCY_MODE=multi`, shop resolved by storefront host | `modules/tenancy/src/config.ts`, `resolve.ts` |
| Shop subdomains | `<slug>.ROOT_DOMAIN`; slug is random `shop-xxxxxxxx` | `modules/tenancy/src/provisioning.ts` |
| Custom domains | DNS TXT verify `_shopnex-challenge.<domain>`, 20 per shop | `modules/tenancy/src/domains.ts` |
| Wildcard SSL | Caddy `*.ROOT` needs DNS-01 plugin (`SITE_TLS_FILE`) or a CDN. With nginx: `deploy/nginx/issue-wildcard-cert.sh` (acme.sh + DNS-01) | `deploy/start.sh`, `deploy/nginx` |
| Custom-domain SSL | Upstream: not present. SoftoChain: nginx block + certificate per verified domain, created by `deploy/nginx/softosites-sync-domains.sh` from `GET /api/tls/domains` (Caddy `ask` variant kept, unused) | `deploy/nginx`, `modules/softochain/src/tls.ts` |
| Per-shop theme | `shop_themes.draft` / `.published` JSON + `files` | `modules/theme/src/theme.schema.ts` |
| Themes | 5 Liquid themes, Shopify-style `sections/`, `templates/`, `locales/` | `templates/storefront/themes/` |
| Manual payments (COD, bank) | provider `manual`, staff mark paid | `modules/payments/src/payments.schema.ts` |
| Payment apps | app registers a method + payment/refund session URLs | `modules/payments/src/methods.ts` |
| Currency, language per shop | `shops.currency` (default USD), `shops.language` (default en) | `modules/core/src/core.schema.ts` |
| Login | Better Auth: email, Google One Tap, organizations (= shops), super-admin + impersonate | `modules/auth/src/index.ts` |
| Platform admin | read-only overview + shop/user lists for super admins | `modules/tenancy/src/platform.ts` |
| Built-in AI | Claude/OpenAI providers for product description, SEO, page text | `modules/ai/src/builtin/` |
| Shop suspension / plans / limits | **Not present** | — |
| SSO from an outside system | **Not present** | — |

## 4. What we add or change

Rule: build as a ShopNex **app** or a **new module** first; patch core only when there is no other way. Every core
patch is listed in `docs/softochain/PATCHES.md` with the reason, so upstream updates stay mergeable.

| # | Work | Where | Core patch? |
|---|---|---|---|
| A1 | Shop `status` (trial, active, suspended, expired) + `trial_ends_at`, `plan`; storefront shows a "preview ended" / "suspended" page | tenancy + storefront | yes |
| A2 | Slug = project number for previews (`p10234`), chosen name for paid sites | tenancy/provisioning | yes, small |
| A3 | Plan limits: products, staff, AI edits per day, custom domains | tenancy | yes |
| A4 | SSO: `/api/sso/fossbilling?token=` — verify HMAC/Ed25519 signed, 60 s, one-time token; create or log in user | auth | yes, small |
| A5 | Provisioning API for FOSSBilling: create / suspend / unsuspend / terminate / change plan | new module `softochain` | no (new module) |
| A6 | Custom-domain TLS: **nginx** (default): host sync script reads `/api/tls/domains`, issues the certificate, writes the server block. Caddy `on_demand_tls { ask … /api/tls/allowed }` kept as optional | deploy + small route | yes, small |
| A7 | BD defaults: BDT, `bn` language + Bangla locale files, Bangla fonts in themes, ৳ formatting check | settings, themes | maybe |
| A8 | Branding: SoftoChain name, logo, colours, emails; hide sign-up (sign-up only via FOSSBilling); "Back to SoftoChain" link | admin-ui | yes, small |
| B1 | PiPra payments app (bKash/Nagad/Rocket/Upay) | new app | no |
| B2 | COD + delivery charge zones (inside/outside Dhaka) | shipping settings / app | check |
| B3 | Courier app: Steadfast, Pathao (create parcel, tracking) | new app | no |
| C1 | AI builder app page: no-login start at `/build?q=`, live build steps, chat + voice input, click-to-edit preview, desktop/mobile toggle, edits `shop_themes.draft`, publish; later: build from a screenshot/link of a liked site | new app (embedded) | no |
| C2 | Section library: our Liquid sections (hero, services, products, offer, testimonial, team, contact, footer…) with schemas | themes | no |
| C3 | 10 store themes + 3 business/portfolio themes (no cart), then presets for BD business types (coaching, pharmacy, tailor, parlour, doctor, restaurant, election candidate…), each Elegant + Modern animated | themes | no |
| C4 | Asset handling: logo → favicon + palette, photo placement, image resize (exists) | AI app | no |
| C5 | Daily AI usage limit per plan; cost logging | AI app + A3 | no |
| D1 | FOSSBilling "SoftoSites" server module (PHP): provisioning calls + "Open builder" SSO button | FOSSBilling | n/a |
| D2 | Domain auto-connect: on domain order, Spaceship DNS → our VPS, then add + verify in ShopNex | FOSSBilling + A5 | n/a |
| B4 | Booking app: services, staff, time slots, bKash/Nagad advance, SMS reminder; AI booking chat later (idea from vigit.me) | new app | large |
| B5 | Digital products: download link by SMS + email after payment | new app | medium |
| B6 | QR restaurant menu + table QR orders | theme preset + app | medium |
| B7 | Bio-link page (link-in-bio) per shop | theme preset | small |
| D3 | Preview → purchase flow: banner "23 h left — go live", buy link prefilled with project number | storefront + FOSSBilling | small |
| D4 | Expiry jobs: trial ends at 24 h → expired page; delete data after 7 days; plan unpaid → suspend | worker | uses A1 |

## 5. AI builder — how it works

- AI never writes Liquid at run time. It returns a **theme document patch** (sections, order, settings, text, image
  references) that is validated against each section's schema, then saved to `shop_themes.draft`. Preview re-renders.
- Every section has fixed **slots** (`hero.image`, `header.logo`, `contact.phone`); uploads and info go into slots.
- Missing info → placeholder text + free stock photo, highlighted in preview. Never invent phone numbers or addresses.
- Model: a cheap fast API model for live edits (Gemini Flash / Groq), Claude API for the first full build if quality
  needs it. Not a Claude subscription (not allowed for a customer-facing product).
- Undo = keep every draft version. Publish = copy draft to published.
- Later, paid plans only: "custom section" mode where AI writes a new Liquid section in a sandbox, it is rendered and
  checked, then added to that shop's `files`.

### 5.1 Ideas taken from vigit.me (checked 2026-12-17)

vigit.me ("VigitMe AI") is a live BD competitor doing the same thing in Bangla. What we saw on their site, and what we
take:

| Seen on vigit.me | We take it as |
|---|---|
| No login to start: `/build?q=<one line>` → AI names the business type → picks a layout → asks name, area, phone, products (optional) → preview on the right | Same: `softochain.com/build?q=` opens the builder with no account; account needed only to save (D3) |
| Build steps shown live ("reading your text", "business found: boutique", "picking layout", "matching colours and fonts", "arranging sections") | Same progress list while the theme patch is made (C1) |
| About 95 business types, each in "Elegant" and "Modern animated" versions, including BD-specific ones: UP chairman/ward councillor candidate, coaching, pharmacy, diagnostic centre, tailor, printing press, convention hall | Our C3 list grows from 10+3 to BD business types; one section library, many presets (preset = section order + colours + copy). Election-candidate pages are a seasonal BD opportunity |
| Upload a screenshot or link of a site you like → "we'll build something close" | Phase 2 of C1: vision model reads the screenshot → picks preset + colours. No copying of the other site's text or images |
| Voice input ("say it") and Bangla or English chat | Voice input via Whisper (Groq free tier) in the builder chat |
| Edit by clicking text and photos, add sections, desktop/mobile toggle | Inline edit on the preview + device toggle (C1) |
| AI translates the site Bangla ↔ English, owner checks before saving | A7 plus AI translate button |
| AI booking receptionist: customer types or speaks in Bangla, English or Banglish, sees real free slots, pays an advance by bKash/Nagad, gets an SMS reminder; the owner can ask "who is booked tomorrow?" | New item **B4 Booking app** (ShopNex app): services, staff, slots, advance payment, SMS reminder; AI chat on top later |
| Extra products: QR restaurant menu, bio-link pages (5 per plan), e-book/digital products with a download link after payment, verified buyer reviews with Google stars (Product schema) | New items **B5 digital products**, **B6 QR menu**, **B7 bio-link page**; reviews use ShopNex reviews + schema |
| Payments go to the shop's own PayStation/EPS account, plus COD and courier | B1 PiPra + B2 COD; later let a shop connect its own gateway |
| Cloudflare human check before generation | Turnstile on the free builder (abuse/AI cost guard) |
| Live sample sites per business type you can open on a phone, and "build mine like this" | Gallery of live demo shops on `demo-<type>.<ROOT>` |

Their prices (seen 2026-12-17, yearly price shown per month): Website ৳333/mo (৳3,990/yr), Website + Booking ৳499/mo
(৳5,990/yr), Website + E-commerce ৳833/mo (৳9,990/yr; 1,000 orders and 100 bookings a month, then ৳5 each). Free trial
14 days, no card. AI text quota 50 / 100 / 200 a month. These are the market prices our section 6 must beat or match.

### 5.2 WordPress version: SoftoChain AI Builder plugin (idea from Hostinger, checked 2026-12-17)

Hostinger's "AI Website Builder for WordPress" (hostinger.com/ai-website-builder-for-wordpress): during onboarding the
customer types the site idea and name; AI makes a layout with filled-in text and images; editing is in the normal
Gutenberg block editor (Elementor also supported); after that it is a normal WordPress site (any theme or plugin).
It comes with every hosting plan, and AI use is not limited.

**Ours:** a plugin, **SoftoChain AI Builder** (slug `softochain-ai-builder`, GPL-2.0+ as WordPress requires). It is
installed and activated automatically on every WordPress our hosting installs.

How it works:
- **One AI engine, two outputs.** The builder API (`app.softochain.com/api/builder`) turns a prompt into a neutral
  **site plan** JSON (business type, pages, sections, text, colours, fonts, image slots). ShopNex turns it into theme
  JSON (C1). The plugin turns it into **WordPress block patterns + a block theme `theme.json`**. Text, business types
  and presets are written once and used by both.
- **First login wizard** in wp-admin: one line (Bangla/English, voice too), name, phone, area, logo, colours → pages,
  menu, images in the Media Library, site title/logo/colours set. All of it is editable with normal Gutenberg blocks.
- **AI in the editor:** a sidebar to rewrite, translate (Bangla ↔ English), or make a section shorter; a "new page with
  AI" button.
- **Shop sites:** if it is a store, the wizard installs WooCommerce and adds BDT, COD and Dhaka/outside shipping
  zones, plus a PiPra payment gateway plugin (later).
- **No AI key in the plugin.** The plugin calls our API with a site token. The token is tied to the FOSSBilling hosting
  order, so the AI limit follows the plan, and the token stops working if the order is cancelled. On a non-SoftoChain
  host the plugin works in a free mode (5 AI builds/day) that shows "Hosted by SoftoChain" offers, so it also brings
  traffic (free-tools plan, section F).
- **Theme:** our own lightweight block theme, `softochain-base` (FSE, no page builder), installed with the plugin.
  Elementor compatibility comes later, if customers ask.

Auto-install on our hosting (checked on the server 2026-12-17): Hestia 1.10.10. Its WordPress quick installer is
`/usr/local/hestia/web/src/app/WebApp/Installers/WordPress/WordPressSetup.php`, and wp-cli is at `/usr/local/bin/wp`.
`setupApplication()` runs `wp config create`, the install, and the language. After the language step we add
`wp plugin install <our zip url> --activate`, `wp theme install softochain-base --activate`, and
`wp option update softochain_site_token <token>`. A Hestia upgrade overwrites that file, so a small script re-applies
the patch (idempotent) and a daily cron checks it. Customers who upload their own WordPress can download the plugin
from the client area.

Work items:

| # | Work | Where | Size |
|---|---|---|---|
| E1 | Site-plan JSON format shared by ShopNex and WordPress; builder API returns it | builder API | medium |
| E2 | Plugin: wizard, page/menu/media creation from a site plan, AI sidebar, token + limit, free mode | new repo `Softochain/softochain-ai-builder` (PHP + React block editor UI) | large |
| E3 | `softochain-base` block theme + block patterns for each section in the library | same repo | large |
| E4 | Hestia installer patch + re-apply script + cron; token issued from the FOSSBilling order | server + FOSSBilling module | small |
| E5 | WooCommerce BD setup (BDT, COD, zones) + PiPra gateway plugin | plugin | medium |
| E6 | Submit a free version to wordpress.org (traffic) | wordpress.org | small, after E2 is stable |

## 6. Plans (draft, prices to be decided by the owner)

| Plan | For | Includes |
|---|---|---|
| Free preview | everyone | 24 h live on `p<no>.<ROOT>`, 20 AI edits, demo checkout only (vigit.me gives 14 days: owner to decide 24 h vs 7/14 days) |
| Business Site + Booking | parlour, doctor, coaching | Business Site + B4 booking, SMS reminder |
| Business Site | company / portfolio | subdomain + custom domain, pages, contact form, X AI edits/day |
| Online Store | shops | + products, orders, COD + bKash/Nagad, courier, X products |
| Store Pro | bigger shops | more products/staff/AI, custom sections |

Domain sold separately (current price list), auto-connected.

## 7. Phases

| Phase | Goal | Done when | Estimate |
|---|---|---|---|
| 0 Setup | Fork, tools, specs | Fork on Softochain, OpenSpec initialised, this plan committed | done 2026-12-16 |
| 1 Prove the base | Run ShopNex multi mode locally | 2 shops, COD order, BDT + Bangla, custom domain on local DNS, data isolated; written test report | 1–2 days |
| 2 Platform core | A1–A8 | Trial/suspend/limits/SSO/on-demand TLS working with tests | 1–1.5 weeks |
| 3 BD commerce | B1–B3 | Real PiPra payment and Steadfast parcel on staging | 1 week |
| 3b Extra apps | B4–B7 | Booking with bKash advance + SMS reminder, digital download, QR menu, bio-link working on staging | 2 weeks (after launch is fine) |
| 5b WordPress plugin | E1–E5 | New WP install on our hosting opens the wizard, builds a 4-page site from one line in < 60 s, editable in Gutenberg; WooCommerce store with COD works | 2–3 weeks (parallel with 5) |
| 4 Themes | C2–C3 | Section library + 3 store + 1 business theme, mobile + Bangla checked | 1–2 weeks (parallel) |
| 5 AI builder | C1, C4, C5 | Chat → full site in < 30 s, edits in < 5 s, undo, publish, daily limit | 1.5–2 weeks |
| 6 Billing link | D1–D4 | Buy in FOSSBilling → site live; unpaid → suspended; domain bought → connected with SSL | 1 week |
| 7 Production | §8 checklist | All items green on staging, then live | 1 week |
| 8 Beta | 5–10 real customers | Feedback fixed, first paid renewals | 2–4 weeks |

Rough total to public launch: **8–10 weeks**, faster if phases 3–5 run in parallel.

## 8. Production checklist

- **Server**: separate VPS (4 GB RAM to start), Docker Compose, Postgres with daily dump; staging compose beside it.
- **DNS/SSL**: the wildcard `*.aisitebuilder.softochain.com` needs DNS-01 at whoever hosts the DNS of softochain.com (acme.sh plugin, or delegate that one sub-zone to Cloudflare); customer domains use HTTP-01 per domain (nginx + certbot).
- **Backups**: nightly Postgres dump + uploads to Google Drive with rclone (same setup as the hosting backups),
  7 daily + 4 weekly retention, monthly restore test (built: `deploy/ops/`, `docs/softochain/BACKUP-RESTORE.md`).
- **Monitoring**: Uptime Kuma for `app.`, a test shop and checkout; error tracking (GlitchTip or Sentry); disk/RAM alerts.
- **Security**: `SETUP_TOKEN` (upstream PR open) so nobody claims a fresh install; super-admin with 2FA; secrets
  only in `.env` on the server; rate limits on login, AI and sign-up; certificates are requested only for domains in
  ShopNex's verified list (`/api/tls/domains`, token-protected; the `/api/tls/*` and `/api/softochain/*` paths are 404 on shop and customer hosts).
- **Abuse**: preview sites `noindex`, demo checkout only; report-abuse link; phishing keywords check on publish;
  super-admin suspend button.
- **Tests**: unit tests (existing `pnpm test`), e2e with Playwright (existing `e2e/`) extended for preview,
  purchase, suspend, SSO, domain connect, AI build; CI on every push (GitHub Actions in the fork).
- **Upgrades**: pin ShopNex version; merge upstream into `main`, rebase/merge to `softochain`, run tests on staging,
  then deploy.
- **Legal**: terms, privacy, refund, acceptable-use pages for site builders; theme images with commercial-safe
  licences only (replace the Burst-licensed demo photos).
- **Support**: help pages in Bangla, WhatsApp support link in admin.

## 9. Working method

- **OpenSpec** is the spec system in this repo (`openspec/`). Each item in §4 becomes one change:
  `openspec/changes/<id>/` with proposal, tasks and spec deltas, archived when shipped. Chosen over spec-kit for
  this repo because it is built for changing an existing codebase. spec-kit (`specify`) stays installed for new
  stand-alone services if needed.
- **Superpowers skills** for every coding task: brainstorming → writing-plans → test-driven-development →
  systematic-debugging → verification-before-completion. Nothing is called done without a test or a screenshot.
- Upstream `CLAUDE.md` asks for screenshots in PRs to upstream; for our fork, screenshots go in the PR to
  `softochain` only and never into upstream's screenshot repo.

## 10. Needed from the owner

1. Root domain for customer sites (proposal `softochain.site`), and a free Cloudflare account for its DNS.
2. A new VPS (4 GB RAM, Ubuntu 24.04) for SoftoSites, separate from the Hestia server.
3. An AI API key for the live builder (Gemini or Groq; Claude API optional), with a monthly budget cap.
4. Plan prices (§6) and AI edit limits.
5. Steadfast / Pathao merchant API keys when phase 3 starts.
