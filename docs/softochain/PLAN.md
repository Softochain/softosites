# SoftoSites — AI Website + Store Builder on SoftoChain

Working name: **SoftoSites** (can be renamed). Owner: SoftoChain. Base: fork of ShopNex v0.19.0 (MIT).
Repo: https://github.com/Softochain/softosites — branch `softochain` (our work), `main` (mirror of upstream).
Local: `K:\SoftoSites`. Plan written 2026-12-16 from reading the ShopNex code at tag v0.19.0.

---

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
                    ├─ Caddy: wildcard *.<ROOT> (DNS-01 via Cloudflare) + on-demand TLS for custom domains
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
| Wildcard SSL | Caddy `*.ROOT` needs DNS-01 plugin (`SITE_TLS_FILE`) or a CDN | `deploy/start.sh` |
| Custom-domain SSL | **Not present** (no `on_demand_tls` in Caddyfiles) | `deploy/Caddyfile*` |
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
| A6 | On-demand TLS: Caddy `on_demand_tls { ask <app>/api/tls/allowed }` + endpoint that says yes only for verified domains | deploy + small route | yes, small |
| A7 | BD defaults: BDT, `bn` language + Bangla locale files, Bangla fonts in themes, ৳ formatting check | settings, themes | maybe |
| A8 | Branding: SoftoChain name, logo, colours, emails; hide sign-up (sign-up only via FOSSBilling); "Back to SoftoChain" link | admin-ui | yes, small |
| B1 | PiPra payments app (bKash/Nagad/Rocket/Upay) | new app | no |
| B2 | COD + delivery charge zones (inside/outside Dhaka) | shipping settings / app | check |
| B3 | Courier app: Steadfast, Pathao (create parcel, tracking) | new app | no |
| C1 | AI builder app page: chat + live preview, edits `shop_themes.draft`, publish | new app (embedded) | no |
| C2 | Section library: our Liquid sections (hero, services, products, offer, testimonial, team, contact, footer…) with schemas | themes | no |
| C3 | 10 store themes + 3 business/portfolio themes (no cart) | themes | no |
| C4 | Asset handling: logo → favicon + palette, photo placement, image resize (exists) | AI app | no |
| C5 | Daily AI usage limit per plan; cost logging | AI app + A3 | no |
| D1 | FOSSBilling "SoftoSites" server module (PHP): provisioning calls + "Open builder" SSO button | FOSSBilling | n/a |
| D2 | Domain auto-connect: on domain order, Spaceship DNS → our VPS, then add + verify in ShopNex | FOSSBilling + A5 | n/a |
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

## 6. Plans (draft, prices to be decided by the owner)

| Plan | For | Includes |
|---|---|---|
| Free preview | everyone | 24 h live on `p<no>.<ROOT>`, 20 AI edits, demo checkout only |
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
| 4 Themes | C2–C3 | Section library + 3 store + 1 business theme, mobile + Bangla checked | 1–2 weeks (parallel) |
| 5 AI builder | C1, C4, C5 | Chat → full site in < 30 s, edits in < 5 s, undo, publish, daily limit | 1.5–2 weeks |
| 6 Billing link | D1–D4 | Buy in FOSSBilling → site live; unpaid → suspended; domain bought → connected with SSL | 1 week |
| 7 Production | §8 checklist | All items green on staging, then live | 1 week |
| 8 Beta | 5–10 real customers | Feedback fixed, first paid renewals | 2–4 weeks |

Rough total to public launch: **8–10 weeks**, faster if phases 3–5 run in parallel.

## 8. Production checklist

- **Server**: separate VPS (4 GB RAM to start), Docker Compose, Postgres with daily dump; staging compose beside it.
- **DNS/SSL**: `<ROOT>` on Cloudflare DNS (free) so Caddy can do the wildcard via DNS-01; on-demand TLS with `ask`.
- **Backups**: nightly Postgres dump + uploads to Google Drive with rclone (same setup as the hosting backups),
  14-day retention, monthly restore test.
- **Monitoring**: Uptime Kuma for `app.`, a test shop and checkout; error tracking (GlitchTip or Sentry); disk/RAM alerts.
- **Security**: `SETUP_TOKEN` (upstream PR open) so nobody claims a fresh install; super-admin with 2FA; secrets
  only in `.env` on the server; rate limits on login, AI and sign-up; Caddy `ask` endpoint so SSL is issued only for
  verified domains.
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
