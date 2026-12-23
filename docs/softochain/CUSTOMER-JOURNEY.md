# SoftoSites customer journey: softochain.com dashboard, SC Panel, WordPress

Audited and tested on 2026-12-23 against the live server (156.67.26.202) with an internal QA client only
(FOSSBilling client #3549 `sites-qa@softochain.com`, "SoftoSites QA Test") and a throw-away Hestia user (`sstestwp`, deleted
after the test). No real customer, customer site, PiPra setting or DNS record was touched.

Status words: **Working** = tested end to end today. **Working (QA only)** = works, but only the allowlisted QA client
sees it until the owner turns the rollout on. **Not deployed** = code exists and is pushed, not live yet.
**Not built** = missing. **Owner decision** = blocked on a choice only the owner can make.

## Summary

| # | Step | Status |
|---|------|--------|
| A1 | Client logs in at softochain.com → "Websites" item in the client sidebar and a home card | Working (QA only) — local build of `feature/sites` against the live API; live storefront deploy is with Miso |
| A2 | /client/sites: describe the business, pick a category, press Build | Working (QA only) |
| A3 | Preview site created on ShopNex (`p<project>.aisitebuilder.softochain.com`, 24 h) | Working (QA only) |
| A4 | AI writes the site from the customer's prompt | **Built (branch feat/ai-site-build, not deployed)**: creating a preview queues one AI build per shop (`softochain_site_builds`, migration 0079). It runs `site.build` through `generations.run` (kind `build`, so it counts against the plan's AI builds; platform key pool), turns the description + category + language (bn/en) into theme colours/fonts, home sections from the section library (checked with the editor's section validation; never custom HTML, links stay on the shop), an About page, the main menu, SEO and 3–6 draft products for shops that sell, and publishes it as the preview (editable in the visual editor). AI failure or no description → the category template (status `fallback`). Status in the shop view (`build`), `POST /api/softochain/shops/:id/build` retries a failed one, the sweeper resumes stale jobs. FOSSBilling: `client/sites/build_status` and `build_retry`; the Websites page still has to show it (client theme lives outside this repo). Server check: `pnpm --filter @shopnex/softochain test:site-build` |
| A5 | Preview opens over HTTPS | Working for p10037 only — **needs automatic per-shop certificates** (see "Preview HTTPS") |
| A6 | "Edit with AI" → single sign-on into the builder (Online store / theme editor) | Working (fixed today: it pointed at `/builder/<slug>`, a route that does not exist) |
| A7 | "Products & orders" → single sign-on into the shop admin | Working |
| A8 | Go live: choose plan + free subdomain / own domain / new domain → cart → pay (bKash, Nagad, Rocket, Upay) | **Owner decision** — page works, but shows "No plans are available" because products 32–34 are disabled and unpriced |
| A9 | After payment: site switches to live, domain connected | Not tested (needs A8; covered by the module's unit tests) |
| B1 | SC Panel (`https://<domain>:2090`, hosting.softochain.com) → "AI Site Builder" item | **Not built** — see "SC Panel" |
| B2 | SC Panel → Websites → Quick install WordPress → AI Builder plugin is there and active | Working |
| C1 | Hestia panel → add WordPress (Web → Quick install) → plugin installed and active | Working (same installer file as B2; tested through the SC Panel installer script) |
| C2 | Plugin wizard builds the WordPress site with AI | Working with the customer's own AI key (OpenAI, Claude, Gemini, compatible) or the offline mock. **SoftoChain hosted AI is not built** in the plugin (it returns a sample plan) |
| D1 | Customer's own WordPress elsewhere → download the plugin zip | Working: https://aisitebuilder.softochain.com/downloads/softochain-ai-builder.zip (200, application/zip) |
| D2 | A public page on softochain.com that links to the download | Not built (storefront, Miso) |

## A. softochain.com client dashboard → SoftoSites

Code: storefront branch `feature/sites` (rebased today onto the live branch `live-sync-2026-12-20`, commits `623dd36`
and `d99a3e7`), FOSSBilling module `Sites` (`integrations/fossbilling/Sites`), ShopNex module `modules/softochain`.

1. Log in at https://softochain.com/client. When `sites` is enabled for the client, the sidebar shows **Websites** and the
   dashboard shows a "Build your website with AI" card. The client asks `client/sites/flag`; the module answers
   `enabled && configured && (rollout = everyone || client id in allowlist)`.
2. **Websites** (`/client/sites`) shows "No sites yet" and the prompt box with quick picks (Online shop, Business site…)
   and a category picker. **Build** calls `client/sites/create_preview`.
3. FOSSBilling signs a request to ShopNex `POST /api/softochain/shops` (HMAC, loopback/IP allowlisted). ShopNex creates
   the shop and owner and returns the slug; FOSSBilling stores project `p10037` with status `preview`, expiry 24 h.
4. The client lands on `/client/sites/<id>`: tabs Overview, Domain, Plan & billing, AI credits, Settings; site address,
   **Open preview in a new tab**, **Go live**, **Edit with AI**, **Products & orders**.
   ![overview](reports/journey-2026-12-23/03-site-overview-preview.png)
5. **Open preview**: `https://p10037.aisitebuilder.softochain.com` shows the shop.
   ![preview](reports/journey-2026-12-23/04-preview-storefront-https.png)
6. **Edit with AI** asks `client/sites/sso_link {target: builder}`; the 60-second one-time token opens
   `aisitebuilder.softochain.com/api/sso/fossbilling?...` which signs the owner in and redirects to `/admin/online-store`
   (theme: KS BootShop; Customize opens the theme editor). **Products & orders** does the same with `/admin`.
7. **Go live** (`/client/sites/<id>/go-live`): 1. plan, 2. address (free subdomain, own domain, buy a domain), 3. review →
   **Add to cart and pay** → normal FOSSBilling checkout with the four mobile wallets. Today it stops at step 1:
   ![go-live](reports/journey-2026-12-23/06-go-live-no-plans.png)
8. After the invoice is paid, the order-activate hook calls ShopNex to make the shop live and connect the domain
   (`ServiceOrderLifecycleTest`).

### Fixed today
- `ssoLink` builder target `/builder/<slug>` → `/admin/online-store` (`Service.php`; tests updated). Deployed to
  `modules/Sites/Service.php` on the server; md5 equals the repo file. Backup:
  `/root/backups/softosites-rollout-20261223/Service.php.bak`.

### Preview HTTPS
`*.aisitebuilder.softochain.com` is served with the certificate of `aisitebuilder.softochain.com` only (no wildcard), so
every new preview fails TLS in the browser and in the builder ("Could not reach …/shopnex/theme.json"). Today
`p10037` got its own Let's Encrypt certificate through the existing `deploy/nginx/softosites-sync-shop-certs.sh`
(HTTP-01, run once with a hand-made host list). For every customer this needs one of:
- **Wildcard certificate (recommended)**: `deploy/nginx/issue-wildcard-cert.sh` with the DNS provider's API token
  (DNS-01). One certificate covers all previews; no rate limits.
- **Per-shop certificates**: add `GET /api/tls/shop-hosts` to ShopNex (the script expects it; it returns 404 today), then
  run the script from a systemd timer. Let's Encrypt allows 50 new certificates per week for softochain.com; the script
  caps itself at 25, which limits previews to ~25 new sites a week.

## B. SC Panel (SC Dashboard, `https://<domain>:2090`)

- SC Panel is ours (`/root/sc-dashboard` on the server, Go `scd` + Svelte SPA in `/usr/local/scdash/dist`), but the
  tree on the server is uncommitted, has no git remote, and another session redeployed it today. It was **not** changed.
- **To add "AI Site Builder"** (owner of SC Panel): in `web/src/App.svelte`, after the "Websites" sidebar link (around
  line 555, and the mobile nav around line 1051), add a link to `https://softochain.com/client/sites` (opens the
  client's Websites page; the client is already signed in from the "Open SC Panel" SSO, or signs in). Optional later: a
  server endpoint that calls FOSSBilling `client/sites/sso_link` to open the builder directly. Also: the panel still
  links `https://billing.softochain.com/...` (now a 301 to softochain.com) — harmless, but can be updated at the same time.
- **WordPress from SC Panel** (Websites → Quick install → WordPress / WooCommerce) runs `v-jade-qi-install`, which uses
  Hestia's `WordPressSetup.php`. That file now calls the SoftoChain hook (section C), so the AI Builder plugin arrives
  automatically. Tested today: install rc=0, plugin `softochain-ai-builder 1.1.0 active`, owned by the hosting user.

## C. WordPress installed from Hestia / SC Panel

Files: `deploy/hestia-wp-hook/` (README there has install, check, kill switch and revert).

1. Customer installs WordPress (Hestia: Web → domain → Quick install App; SC Panel: Websites → Quick install).
2. `WordPressSetup::setupApplication()` finishes, then the marked block `SOFTOCHAIN-AI-BUILDER-HOOK` runs
   `sudo v-softo-wp-addon USER DOCROOT` (never blocks the install).
3. The helper unzips `/usr/local/softochain/wp/softochain-ai-builder.zip` into `wp-content/plugins/` as the user (skips if
   present) and activates it; if WordPress is not installed yet, a one-shot mu-plugin activates it on first load and
   deletes itself.
4. The customer opens wp-admin → **AI Site Builder** → answers the questionnaire → reviews the AI plan → Build. AI comes
   from the customer's own key (Settings → AI provider) or the mock provider. "SoftoChain hosted AI" is a placeholder.

Test evidence (2026-12-23, test user `sstestwp`, fake domains `wphooktest*.softochain-qa.test`, deleted afterwards):
- full install via `v-jade-qi-install`: `plugin copied` → `plugin active`; `wp plugin list`: `softochain-ai-builder active 1.1.0`.
- running the helper again: `plugin folder already present, not copied`, still active (idempotent).
- WordPress not yet installed: `activation queued for first load` → after install, active; mu-plugin gone.
- helper with another user's docroot: refused, exit 1.
- Not tested: the click path in Hestia's own web UI (same PHP file, runs through `sudo`, which `hestiaweb` may use for
  `/usr/local/hestia/bin/*`).

## D. Customer's own WordPress

Download https://aisitebuilder.softochain.com/downloads/softochain-ai-builder.zip → wp-admin → Plugins → Add New →
Upload → Activate → AI Site Builder. Same zip as the hosting hook (sha256 `3c1927d5da4dc3e3…`). Built with
`integrations/wordpress/softochain-ai-builder/bin/package.sh`.

## Rollback

| Change | Rollback |
|---|---|
| Sites flag on for QA client 3549 only | Restore `/root/backups/softosites-rollout-20261223/extension_meta_mod_sites.sql`, or set `enabled=false` in the module settings |
| `Service.php` builder link | `cp /root/backups/softosites-rollout-20261223/Service.php.bak /home/softoboss/web/billing.softochain.com/public_html/modules/Sites/Service.php` |
| p10037 certificate | `cp /root/backups/softosites-rollout-20261223/softosites-00-shopcerts.conf.bak /etc/nginx/conf.d/softosites-00-shopcerts.conf && nginx -t && systemctl reload nginx` |
| Download location | `cp /root/backups/softosites-rollout-20261223/softosites-00-base.conf.bak /etc/nginx/conf.d/softosites-00-base.conf && nginx -t && systemctl reload nginx` |
| WordPress hook | `/root/softochain-wp-hook/apply-hestia-hook.sh --revert` (or restore `/root/backups/softosites-wp-hook-20261223/WordPressSetup.php`); kill switch: `touch /usr/local/softochain/wp/disabled` |
| Storefront screens | Not live. If Miso deploys them and they must go: redeploy `live-sync-2026-12-20` without the merge, or set Sites `enabled=false` (all screens hide) |
| QA data | QA client #3549 and its preview `p10037` expire/delete from the client area; they are internal test records |

## Owner decisions

1. Prices for Business Site / Online Store / Store Pro (FOSSBilling products 32–34, disabled today) — go-live needs them.
2. Preview certificates: give the DNS API token for a wildcard certificate (recommended), or accept ~25 new previews a week.
3. AI content from the prompt: build generation on shop creation with the Gemini key pool already on the server
   (`SOFTOSITES_AI_GEMINI_KEYS`), or launch first with templates only.
4. Rollout: keep QA-only, add the owner's own client id, or `everyone` — only after 1–3.
5. SC Panel "AI Site Builder" entry: whoever owns SC Panel adds the link above.
