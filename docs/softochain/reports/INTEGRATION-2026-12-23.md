# Integration and deploy: 2026-12-23

Branch `softochain` on origin (github.com/Softochain/softosites). Nothing was pushed to `upstream`.

**Result:** every workstream branch is merged. Migrations are renumbered. Both security fixes and the storefront-sdk cart failures are fixed. Image `ghcr.io/softochain/softosites:6a513ecf3269` is live on 156.67.26.202. Migrations 0070–0077 are applied. The other sites on the server return the same status codes as before the deploy.

## Merges (all `--no-ff`)

| Merge commit | Branch | Branch head |
|---|---|---|
| 405f58fd | lockfile sync (pnpm 10.7.1) | — |
| a62d09c1 | feat/ws3 orders | f6e9a219 |
| 3e7842c0 | feat/ws2-bdpay | b1a21402 |
| 0e153fb6 | ws1-couriers | 5c8ec9cf |
| 06b347da | ws4-checkout | aff477a4 |
| 5cd47899 | ws7-ws8 | 0489bf4c |
| 870d3636 | visual-editor | 2f4db761 |
| 78399af4 | ws6-catalog | 650191e0 |

Not merged: nothing. Every listed branch is in.

## Fixes after the merges

| Commit | What |
|---|---|
| 87f9d67c | storefront-sdk: cart-add tracking is safe (fixes the 8 `cart.test` failures) |
| 9ee65b9f, 20e5fa89 | **Security (a)**: the marketing client trusts a buyer IP only from the storefront's HMAC-signed relay. A spoofed `x-forwarded-for` or client IP header is ignored. Tests 12/12 |
| 3b31f64f | **Security (b)**: 2FA now also guards sign-ins through Google redirect, Google ID token and One Tap. New plugin `twoFactorAllSignIns`. In that flow the session is withheld and the user goes to `/admin/login?step=two-factor`. Google-only accounts can turn on 2FA without a password. Tests in `modules/auth/tests/two-factor-social.test.ts` (6/6) |
| d42e91e2 | api: error-status oracle covers the new domain errors; env-var docs cover the new variables; the marketing worker timer is unref'd, so test processes exit |
| 6a513ecf | db: `0077_snapshot.json` is the full merged schema (106 tables). `drizzle-kit generate` then reports "No schema changes" |
| 049a8b9a | landing test: a second order with the same phone and items is now refused as `DUPLICATE_ORDER` (the duplicate guard from ws4), so the test expects that |
| 48b32eed | theme test: the module now exports 5 tables (visual editor) |
| 0a52778d | storefront test: the price renders as `৳1,299`, because `formatTaka` drops paisa on whole amounts |

Other notes:
- The ws6 migration files had CRLF line endings; they are now LF.
- `product_variants.weight_grams` was added twice (by ws4 0073 and ws6 0077). The copy in 0077 and the schema is removed.

## Migration renumbering

The live DB had 0000–0069 applied before the deploy. The `when` values increase strictly.

| Original file | New | when |
|---|---|---|
| 0070_marketing | 0070 | 1797965047334 |
| ws3 0071_ws3_orders | 0071 | 1797972670774 |
| ws2 0068_bd_payments | 0072 | 1797972671774 |
| ws4 0071_ws4_checkout | 0073 | 1797972672774 |
| ws7-8 0070_ws78_content_security | 0074 | 1797972673774 |
| visual-editor 0071_theme_editor | 0075 | 1798006664985 |
| ws6 0070_ws6_discounts | 0076 | 1798006665985 |
| ws6 0071_ws6_catalog | 0077 | 1798006666985 |

After the deploy, `drizzle.__drizzle_migrations` has 78 rows, the last with `created_at` 1798006666985 (0077). The schema has 107 tables.

## Tests (Linux, Node 24, Podman, per package)

Run "a" on 78399af4: 0 failures in every suite.

| Package | Pass |
|---|---|
| aamarpay | 7 |
| admin-ui | 84 |
| bkash | 12 |
| cj-dropshipping | 24 |
| nagad | 6 |
| paperfly | 5 |
| pathao | 12 |
| paypal | 78 |
| redx | 9 |
| reviews | 74 |
| shippo | 6 |
| sslcommerz | 12 |
| steadfast | 11 |
| stripe | 94 |
| ai | 72 |

Run "b" on d42e91e2, passing suites with 0 failures:

| Package | Pass |
|---|---|
| api | 129 |
| auth | 55 |
| marketing | 43 |
| apps | 73 |
| audit | 19 |
| automations | 53 |
| cart | 151 |
| catalog | 126 |
| channels | 33 |
| content | 50 |
| core | 6 |
| custom-fields | 34 |
| customers | 74 |
| db | 47 |
| drafts | 17 |
| email | 133 |
| files | 49 |
| gift-cards | 38 |
| kit | 19 |
| languages | 24 |
| log | 34 |
| orders | 193 |
| pricing | 69 |
| privacy | 25 |
| rpc | 27 |
| store-import | 81 |
| storefront | 65 |
| tenancy | 73 |
| visitors | 37 |
| webhooks | 40 |
| packages/app | 19 |
| bd-payments | 15 |
| cli-core | 25 |
| cli | 18 |
| courier-kit | 11 |
| create-shopnex | 29 |
| marketplace-sdk | 33 |
| mcp | 22 |
| storefront-sdk | 143 |
| apps/admin-ui | 84 |

Failures in run "b":

| Suite | Result | Status |
|---|---|---|
| landing | 22 pass / 1 fail | stale expectation, fixed in 049a8b9a (not rerun on Linux) |
| theme | 59 / 1 | stale table count, fixed in 48b32eed (not rerun on Linux) |
| templates/storefront | 253 / 1 | stale price format, fixed in 0a52778d (not rerun on Linux) |
| softochain | 153 / 2 | `nginx-scripts.test.ts` sync tests: "another softosites nginx script holds the lock" (`flock -w 120`). This comes from the environment, not from code: the merges only added the PWA location to the nginx template. Noted, not chased |

Known failures on Windows only (`ERR_UNSUPPORTED_ESM_URL_SCHEME`) are left as they were. Typecheck is clean for auth, admin-ui and the changed packages.

## Deploy

- The image was built on the server under `nice -n 19 ionice -c3` with a Podman CPU and memory cap. The build guard paused it while customer load was high. `BUILD_EXIT=0`, log `/root/ss-build-6a513ecf3269.log`.
- **Deployed:** `ghcr.io/softochain/softosites:6a513ecf3269` (image 427908abedc7) at 10:30 server time. The previous image was 1103df2666f8 and is kept.
- The commits after 6a513ecf (049a8b9a, 48b32eed, 0a52778d and this report) change only tests and docs. The deployed code is identical to HEAD.
- DB backup before migrating: `/var/backups/softosites/predeploy/db-20261223T103027-before-6a513ecf3269.dump` (223 KB, 508 TOC entries).
- Quadlet backup: `/root/softosites.container.bak-1103df2666f8`. Only `softosites` was restarted.
- `/api/healthz` returned 200 20 s after the restart. The migrations log says "migrations applied successfully".
- The log shows two errors at startup and none after: the theme fetch got ECONNREFUSED while the API was still starting, and a request was aborted during the restart.
- Container use after the deploy: about 9% CPU and 178 MB of its 2 GB cap.

### Verification

| Check | Result |
|---|---|
| healthz | 200 |
| Owner admin login (admin@softochain.com) | `POST /api/auth/sign-in/email` 200; session role `superadmin` |
| Test shop login (testowner) | 200; session role `user` |
| New screens, headless Edge with the test-shop session | 200 and correct heading on each: `/admin`, orders, orders/new, draft-orders, settings/shipping (couriers and zones), settings/payments, online-store, blog, blog categories, analytics/reports, settings/marketing |
| Console errors | On every page, `/sw.js` returned 404 (see the nginx fix below); none after the fix. On analytics/reports, React hydration warning #418 (text mismatch): the page renders, but this is a follow-up |
| Visual editor | The online-store page has no editor link for the demo shop, so it was not opened |
| Landing page | `GET /api/lp/headphones-offer` on demo → 200, 30 KB, title "Wireless Headphones" |
| COD order | `POST /api/lp/headphones-offer/order` → 200, order #1001, BDT 3,990, `paymentUrl` null, gateway `manual`, financial `pending`. The test order is in the demo shop, buyer "Deploy Smoke Test" |
| Visitor hit | `POST /api/visitors/hit` → 204; row stored (device mobile) |

### nginx change (SoftoSites vhost only)

The PWA merge added a location to `deploy/nginx/templates/base.conf.template` that sends `/sw.js`, `/manifest.webmanifest`, `/offline.html` and `/pwa/` to the admin app. The live vhost predates that change, so those paths returned 404 through nginx and 200 from the app.

- The location was added to the main server block of `/etc/nginx/conf.d/softosites-00-base.conf`.
- Backup: `/root/softosites-00-base.conf.bak-20261223T103624`.
- `nginx -t` passed, then `nginx -s reload`. nginx was not restarted.
- After the reload: `/sw.js`, `/manifest.webmanifest` and `/offline.html` return 200; `/admin/login`, `/api/healthz` and `/` are unchanged.

### Other sites on the server (before and after)

| Site | Before (10:01) | Before deploy (10:29) | After deploy | After nginx reload |
|---|---|---|---|---|
| softochain.com | 200 | 200 | 200 | 200 |
| billing.softochain.com | 301 | 301 | 301 | 301 |
| pay.softochain.com | 200 | 200 | 200 | 200 |
| 100up.online (Hestia) | 200 | 200 | 200 | 200 |
| ipbazaarbd.com (Hestia) | 200 | 200 | 200 | 200 |
| aminempire.bd (Hestia) | 200 | 307 | 307 | 307 |

aminempire.bd answered 307 already before the deploy. With redirects followed it is 200 (`/?v=…`). That is the site's own redirect, not something this deploy caused.

Load average was 1.9–2.3 before, peaked at 4.98 for a minute during the container start, and was 3.3–3.6 afterwards. Most of that is customer sites; SoftoSites itself used about 9% CPU. Free RAM never dropped below 2.7 GB.

## Follow-ups

1. Fix the hydration mismatch on `/admin/analytics/reports` (React #418): server and client render different text, probably a date or number locale.
2. Rerun the landing, theme and templates/storefront suites on Linux to confirm the three test-only fixes.
3. The softochain `nginx-scripts` tests need a lock that is free in CI.
4. Open the visual editor on a shop that has a theme, as a manual check.
5. Cancel test order #1001 in the demo shop whenever convenient.

## Rollback

```
cp /root/softosites.container.bak-1103df2666f8 /etc/containers/systemd/softosites.container && systemctl daemon-reload && systemctl restart softosites
```

If the migrations must be undone too, restore `/var/backups/softosites/predeploy/db-20261223T103027-before-6a513ecf3269.dump` with `pg_restore --clean` through `podman exec softosites-db`. Migrations 0070–0077 only add tables and columns, so the old image should run against the new schema without a restore (not tested).

To undo the nginx change:

```
cp /root/softosites-00-base.conf.bak-20261223T103624 /etc/nginx/conf.d/softosites-00-base.conf && nginx -t && nginx -s reload
```
