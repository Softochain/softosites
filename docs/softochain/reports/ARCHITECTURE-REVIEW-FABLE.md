# SoftoSites + WordPress AI Builder: independent architecture review

- **Date:** 2026-12-17
- **Scope:** `K:\SoftoSites` on branch `softochain` at commit `35d2d71d`:
  - `modules/softochain` and its core hooks;
  - `integrations/fossbilling/Sites`;
  - `deploy/nginx`;
  - the dashboard worktree `K:\softochain-storefront-sites` (commits `8e61802`, `44955b8`);
  - the WordPress plugins `integrations/wordpress/softochain-ai-builder` (free) and `softochain-ai-builder-pro`, read from the working tree, including uncommitted files.
- **Method:** read-only.
  - No code was changed, nothing was committed or pushed, and nothing on the server (156.67.26.202) was read or written.
  - No tests ran. The FOSSBilling suite needs `vendor/`, which is missing. The WordPress suite writes into a real WP database. The Node suite needs a database. The only command run was `php -l` on every plugin PHP file, and all files passed.
  - No secrets were printed.
- **Labels:** **VERIFIED** means the code that proves the point was read. **INFERRED** means the impact or precondition depends on something outside the code read (server settings, FOSSBilling core behaviour, runtime).

## 1. Status of the previous review's fixes (`35d2d71d`)

| Fix | Status |
|---|---|
| Paid activation with a custom domain (plan set before the domain is attached) | Fixed for the first attempt (`modules/softochain/src/lifecycle.ts:247-252`). **The retry path is still broken.** See H3. |
| SSO never signs in a super admin | Fixed (`sso.ts:189-190`). It blocks only `role === 'admin'`. **Other existing users can still be taken over.** See C1. |
| Sitemap on non-ecommerce sites; environment variable docs | Present (`templates/storefront/src/pages/sitemap.xml.ts`, `modules/api/src/env-vars.ts:188-214`). Not re-tested. |

## 2. Findings, ranked

### Critical

**C1. SSO and claim pick the user by email, so anyone can take over an existing non-admin account in another tenant.** Code VERIFIED; precondition INFERRED.
- `owner.ts:12-16`: `ensureUser` returns whatever user already has that email.
- `sso.ts:188-195`: `ssoLogin` makes that user owner of the shop in the token and issues a 7-day session as them.
- `lifecycle.ts:202-208`: `claim` takes the same path.
- `sso.ts:190` refuses only the platform super admin. The shop's `owner_ref`/`owner_user_id` is never compared with the token.
- **Attack:** register a FOSSBilling client with the email of a ShopNex user, for example staff invited to someone else's shop. Create a preview, then click "Open builder". You are now logged in as that person, with every shop they belong to (`activeOrganizationId` can be switched).
- **Precondition (INFERRED, server not checked):** FOSSBilling lets a client register, or change their email, without proving they own it.
- **Fix:**
  - Bind the identity to `owner.ref`. Store `fossbilling_client_id` on the user, or a `softochain_identity(user_id, owner_ref)` table.
  - Refuse SSO when the email belongs to a user whose identity was not created by this path.
  - Check that `payload.email`/ref matches the shop's `owner_ref`.
  - Require email verification in FOSSBilling.

### High

**H1. Billing shows a paid site as "live" before ShopNex has activated it, and a permanent failure goes unnoticed.** VERIFIED.
- `integrations/fossbilling/Sites/Service.php:1220-1229` writes `status='live'` and clears `preview_expires_at`, then calls ShopNex.
- A 409, 404 or 400 (suspended, swept or bad slug) sends the job to `failed` (`Service.php:1299-1304`). That produces only a log line.
- The activation domain is never saved to `sites_project.domain`, so the duplicate check at `:650-656` cannot see it.
- **Fix:** add an `activating` state that becomes `live` only from the ShopNex response. On a final failure, alert staff and show it in the admin list.

**H2. Retry jobs ignore order and current state.** VERIFIED.
- `syncOrQueue` changes the local status first and queues a job if the call fails (`Service.php:1160-1172`, `:1337-1356`).
- `runJob` replays the queued action without re-checking the project (`:1278-1296`).
- **Example:** a suspend fails and is queued, an unsuspend then succeeds, and the old suspend later runs and suspends a paying customer.
- **Fix:**
  - Store a per-project sequence number on each job.
  - When a new job is queued, cancel or supersede older pending jobs.
  - In `runJob`, compute the target from the project's current status ("reconcile to desired state") instead of replaying the action.

**H3. An activation retry with a custom domain fails permanently, and so does any request that crashes mid-flight.** VERIFIED.
- The first call uses a random Idempotency-Key (`Service.php:1347`); the retry uses `job-<id>` (`:1293`). Server-side idempotency (`routes.ts:107-130`) therefore never matches, and `activate` runs again.
- `activate` attaches the domain outside the transaction (`lifecycle.ts:250-251`). The tenancy service throws `DOMAIN_TAKEN` for a domain the same shop already has (`modules/tenancy/src/domains.ts:64`). That maps to 409 (`domains.ts:32`), and the PHP client treats 409 as final (`ShopnexClient.php:262-269`).
- The likely trigger is the 15 s client timeout (`ShopnexClient.php:18`) firing after the server has committed.
- Related: if the process dies after claiming an idempotency key, the row stays `status=0` for 24 h (`routes.ts:114-119`, `config.ts:9`), and every retry gets a permanent 409.
- **Fix:**
  - Derive one stable key per logical operation, for example `activate-<project>-<order>`, and reuse it for every retry.
  - Make `attachDomain` idempotent when the same shop already has the domain.
  - Expire `status=0` claims after about 60 s, and return 425 or 503 (retryable) for "still running".

**H4. Suspended, expired and deleted shops keep full admin, API and AI access.** VERIFIED by absence.
- The status gate is wired only into storefront resolution (`gate.ts:63-75`, `tenancy/src/resolve.ts` `gated()`).
- The admin and `adminOrToken` middlewares run only the feature route gates (`modules/rpc/src/index.ts`, `checkRouteGates` in `admin`/`adminOrToken`). No status check exists there.
- So a non-paying or terminated shop can keep editing, using AI and calling the token API. Sessions from SSO last 7 days (`sso.ts:150`), and a deleted shop's data stays for 30 days.
- **Fix:** add a second route gate that refuses every admin route except billing, export and read-only pages when the status is not `trial` or `active`. Revoke the shop's sessions and API tokens on terminate.

**H5. No AI cost control exists, and the Gemini/Groq key pool with failover is not implemented.** VERIFIED.
- `recordAi` (`lifecycle.ts:347-364`) is never called anywhere outside its own module and tests, so the per-plan daily caps (`plans.ts:201-208`) are dead code.
- The only AI path in the platform is the per-shop bring-your-own-key provider (`modules/ai/src/ai.schema.ts:33`, Anthropic and OpenAI only).
- No code in the repo holds multiple platform keys, rotates them, or fails over from Gemini to Groq. It exists only as an idea (`docs/softochain/PLAN.md:123, 265`).
- Once the C5 builder lands without these controls, cost is unbounded.
- **Design to build (P1):**
  - A `platform_ai` service with a key pool in env or a secrets file, never in the DB as plaintext.
  - Per-key health: rate-limit state, a cool-down on 429, and a circuit breaker on 5xx.
  - Weighted round-robin across Gemini keys, then failover to Groq, with an optional Claude call for the first full build.
  - A global daily and monthly spend cap with a kill switch.
  - Atomic per-shop metering, as a conditional `UPDATE … SET n=n+1 WHERE n < cap RETURNING`, not the current read-then-write at `lifecycle.ts:352-363`.
  - Usage logged per shop, model and key for cost attribution.

**H6. WordPress Pro "Power Mode" is gated only by `manage_options`.** VERIFIED.
- Location: `softochain-ai-builder-pro/includes/class-power.php:58-69`.
- It runs PHP, WP-CLI and SQL and writes files.
- It ignores `DISALLOW_FILE_MODS`/`DISALLOW_FILE_EDIT`.
- On multisite, a subsite admin gets code execution across the whole network.
- Generated plugins load on every request from `wp-content/softochain-generated` (`class-generator.php:91-110`).
- On a single site this matches what an admin can already do, so it is **High here and Critical on multisite**.
- **Fix:** on multisite require `is_super_admin()`. Honour `DISALLOW_FILE_MODS`. Keep it off by default even when licensed, and require typing a confirmation to turn it on.

**H7. WordPress snapshot storage puts full DB dumps in `uploads/`, and it grows without limit.** VERIFIED.
- Before run-php or wp-cli, every prefixed table (users, usermeta, options with secrets) is dumped to `uploads/softochain-ai-builder/history/<token>/blobs/...` (`class-snapshot.php`, `class-history.php:60-71`).
- The only protection is an Apache `.htaccess`, which nginx ignores (Hestia serves static files from nginx), plus a 24-character token in the path.
- The size check counts only the entry folder, not `blobs/` (`class-history.php:329`).
- Restore is `DELETE FROM` followed by INSERTs with no transaction (`class-snapshot.php:210-272`). It wipes newer orders and users, and an interrupted restore leaves tables half-empty.
- **Fix:**
  - Store outside the web root (`WP_CONTENT_DIR/../softochain-private` or a `wp_options`-referenced path), or encrypt blobs.
  - Set a total byte cap and prune old blobs.
  - Restore row by row by primary key, inside a transaction, and warn about rows newer than the snapshot.

**H8. The WordPress AI agent has too much power for prompt-injection risk.** Code VERIFIED; exploit path INFERRED.
- The MCP adapter mints an unscoped Application Password for the admin (`softochain-ai-builder/includes/class-mcp-adapter.php:202-219`). That gives the agent all of `/wp/v2` (users, plugins, settings), not just the narrow tool whitelist.
- Woo tools can rewrite the BACS payment instructions and create coupons with no upper limit (`class-woo-tools.php:276-295, 539-555`).
- `woo-update-product` has no per-product `edit_post` check and can set any status (`:424-426, 491-505`).
- **Fix:**
  - Use a dedicated low-privilege "agent" user, or filter Application Password requests down to the plugin's namespace.
  - Require human confirmation for payment settings and for coupons over a threshold.
  - Add per-object capability checks.

**H9. No reproducible production image, no backups and no alerting for SoftoSites.** VERIFIED in the repo; server not checked.
- `deploy/docker-compose.yml:36` pulls the upstream `ghcr.io/shopnex-ai/shopnex:${SHOPNEX_VERSION:-latest}`, which does not contain `modules/softochain`.
- The nginx/Podman runbook leaves the image as `<image>` (`deploy/nginx/README.md:41`).
- Nightly `pg_dump`, a restore test, Uptime Kuma and Sentry/GlitchTip exist only as plans (`PLAN.md:234-236`).
- Every FOSSBilling sync failure is only a log line.
- **Fix:**
  - A CI job that builds and pushes `ghcr.io/softochain/softosites:<git-sha>`. Deploy by digest, never `latest`.
  - Run migrations as a separate step with a pre-deploy `pg_dump`.
  - Nightly dump plus uploads to Drive with rclone (reuse the hosting backup setup), and a monthly restore drill.
  - Alerts for failed jobs, sync-script exit codes, certificate failures and 5xx rate.

### Medium

- **M1. FOSSBilling staff permissions are declared but never checked.** Code VERIFIED; impact INFERRED.
  - `manage_settings`/`manage_projects` are declared (`Service.php:106-111`), but `Api/Admin.php` never calls `checkPermissions*`.
  - Any staff member can change the ShopNex URL. Signed requests and SSO tokens would then go to that host.
  - The signature does not cover the host (`ShopnexClient.php:58-61`), so a captured request can be replayed against the real ShopNex within 5 minutes.
- **M2. Preview abuse and AI cost.** VERIFIED.
  - Logged-in clients are capped at 10 *active* previews, with no limit over time (`Service.php:493-499`).
  - The guest limit of 3 per IP per day is a check-then-insert without a lock, failed attempts are not counted, and IPv6 is limited per /128 (`:520-528`). Turnstile is the real barrier.
- **M3. A timed-out create leaves an orphan shop.** VERIFIED. Any `ShopnexException` from `createShop`, including a timeout, deletes the local row (`Service.php:1497-1498`). ShopNex may have created the shop anyway, and the next create with the same `create-<project_no>` key can get a 409.
- **M4. Some order events are not handled.** VERIFIED for the hooks; FOSSBilling's event names are INFERRED.
  - Only Activate, Suspend, Unsuspend, Cancel and Cron are handled (`Service.php:1085-1105`). Order delete, uncancel and renew are not.
  - Unsuspend sets `live` even on a `deleted` project (`:1165-1166`).
  - There is no admin terminate action.
- **M5. On custom domains, the admin and owner-controlled storefront code share an origin.** INFERRED.
  - `custom-domain.conf.template:36-56` serves `/admin` on the customer's own host.
  - Storefront scripts the owner controls (the `storefrontScriptsApp` route group exists) run on the same origin. A staff member or support person who signs in at `customer.com/site-admin` exposes that session to those scripts.
  - Subdomain shops are safe: their `/admin` redirects to the app host (`base.conf.template:120-122`).
  - **Fix:** never let super admins sign in on customer hosts, scope cookies tightly, and consider redirecting `/site-admin` to the app host with SSO.
- **M6. The provisioning API is public on the app host.** VERIFIED. `base.conf.template:92-105` blocks only `/api/tls/`. FOSSBilling runs on the same server, so add `allow 127.0.0.1; allow 156.67.26.202; deny all;` for `/api/softochain/` as a second layer behind HMAC.
- **M7. Data housekeeping.** VERIFIED.
  - Expired previews are marked but never purged (`lifecycle.ts:325-342`).
  - The sweeper is a per-process `setInterval` (`sweeper.ts:35-42`), so several replicas would race.
  - The `sites_job` and usage tables are never pruned.
  - Purge deletes DB rows only. Uploaded files in storage are probably orphaned (INFERRED).
- **M8. WordPress undo trusts files on disk.** VERIFIED.
  - `maybe_unserialize` runs on stored values (`class-history.php:836, 887`).
  - File restore writes to the manifest path without `resolve()` (`class-snapshot.php:176-182`).
  - The guard copies and unlinks paths from `guard.json` (`mu/guard.template.php:27-45`).
  - Anyone who can write a file in uploads can turn this into object injection or an arbitrary file write.
- **M9. WordPress long requests.** VERIFIED. Provider retries can take more than 270 s (`providers/class-abstract-provider.php:140-181`), plus a repair call (`class-plan-generator.php:267`), and nothing calls `set_time_limit`. A build that fails midway is left "partial" with no rollback (`class-history.php:172-174`).
- **M10. WordPress usage limiter.** VERIFIED. It is one site-wide counter, not per user, the check and the increment are separate steps, and repair calls are not counted (`class-usage-limiter.php:59-86`).

### Low

- **L1. URL validation bug.** `!isset($parts['query'], $parts['fragment'], $parts['user'])` passes unless all three are present (`Service.php:1781`). A bad URL is saved, and later calls fail with uncaught 500 errors.
- **L2. One secret for API signing and SSO, with no key ID or rotation** (`ShopnexClient.php:86, 223`; `config.ts:3`). Derive per-purpose keys with HKDF and support `SOFTOCHAIN_SHARED_SECRET_NEXT` for rotation without downtime.
- **L3. Link schemes are not checked.** `live_url`/`preview_url` go into `href` without a scheme check (`templates/admin/mod_sites_projects.html.twig:118`).
- **L4. Transport hardening.** `CurlHttpTransport` has no response size cap (`CurlHttpTransport.php:17-37`), and `$secret` lacks `#[\SensitiveParameter]` (`ShopnexClient.php:47`).
- **L5. Schema gaps.**
  - No unique constraint on `shopnex_shop_id`, `domain` or `order_id` (`Service.php:188-218`).
  - The FOSSBilling module has no migration versioning.
  - `softochain_shops` has no index on `status`/`purge_after` (`0062_softochain_platform.sql`).
- **L6. Clean-up on every request.** Nonce and idempotency tables are cleaned with a DELETE on every request (`routes.ts:52, 112`). That is fine now; move it to the sweeper at scale.
- **L7. Dashboard tab opener.** The SSO tab is opened with `window.open('', '_blank')` and `opener` is not cleared (`softochain-storefront-sites/web/src/routes/client/sites/[id]/+page.svelte:76-83`). Set `win.opener = null`.
- **L8. TLS token in query strings.** The TLS token is accepted in the query string, so it ends up in logs (`routes.ts:216, 225`). `/api/tls/allowed` is open when the token is unset, but nginx blocks `/api/tls/` publicly anyway.
- **L9. WordPress crypto and recovery.**
  - `class-crypto.php:205-208` has a hard-coded fallback key `softochain-test-key` and does not check the result of `openssl_encrypt`.
  - The recovery link is a GET with a key, so the key reaches access logs (`guard.template.php:167-174`).
  - The `status` tool exposes ABSPATH and the PHP version (`class-mcp-adapter.php:96, 106`).
- **L10. The "keyless localhost" provider cannot work.** `wp_safe_remote_post` blocks private IPs (`providers/class-openai-compatible-provider.php:318-321`). That is good for SSRF but a functional bug: document it or allow it behind an explicit admin opt-in.

## 3. WordPress.org compliance (free package)

**Blockers to fix before submitting:**
1. The `readme.txt` "External services" section is incomplete. It needs terms of service and privacy links for each provider. It must also disclose that the hosted provider sends `home_url` (`providers/class-softochain-provider.php:392`) and that add-media fetches URLs the agent supplies.
2. One-click install of the MCP Adapter plugin from a URL a filter can change (`class-mcp-adapter.php:115-150`). Reviewers usually reject this; link to the plugin directory instead.
3. The activation redirect is discouraged (`class-admin.php:90-92`). `load_plugin_textdomain` is unnecessary on WP.org (`class-plugin.php:64`). Check that "Tested up to: 7.2" matches the current release.
4. Stale artefacts: `docs/softochain/reports/wp-plugin/softochain-ai-builder.zip` still contains `class-mcp-endpoint.php`. The README and `novamira-evaluation.md` there describe the old endpoint, "9 tools" and a "locked UI".

**Passes (VERIFIED):**
- Pro is a separate add-on that registers its builders through filters. The free package has no locked or trial code (guideline 5).
- The licence check runs offline with Ed25519, so nothing phones home (guideline 7).
- GPL-2.0-or-later; the text domain matches the slug.
- ABSPATH guards are present, and uninstall uses WP_Filesystem.
- `package.sh` leaves out tests, `bin` and `vendor`. No obfuscated code.

## 4. Checked and sound (VERIFIED)

- **HMAC provisioning:**
  - The PHP client and `signing.ts` sign the same canonical string: method, path with query, and sha256 of the raw body.
  - The server checks the signature before touching the nonce table, uses `timingSafeEqual`, allows ±300 s and keeps nonces for 600 s.
  - Header formats are strict, the body is capped at 100 KB, and idempotency keys are claimed atomically with a request hash (`routes.ts:38-130`).
- **SSO token:** 60 s lifetime enforced as an exact `exp-iat`. The single-use `jti` is spent only after validation. `next` is restricted to the shop's own `/admin` or `/builder/<slug>` (`sso.ts:58-64`). Responses send `no-store` and `no-referrer`.
- **FOSSBilling client API:** no IDOR found. Every client method loads rows by `id AND client_id`. Cart tampering with `sites_project_id` is blocked. SQL is fully parameterised. Twig has no `|raw`.
- **Secrets:** the admin API returns only "set/not set", and logs carry error codes, not secrets. The transport has redirects off, TLS verification on, HTTPS only and timeouts. Guest IPs are stored as salted hashes, and claim tokens are hashed.
- **nginx automation:**
  - Domains are validated again in bash before they reach a template (`lib.sh:45-49`).
  - The sync list is parsed with a strict regex (`softosites-sync-domains.sh:40-41`).
  - Every change is `nginx -t` tested, then reloaded or rolled back (`lib.sh:98-128`).
  - A `MAX_REMOVALS` guard stops mass deletion when the API misbehaves.
  - Provisioning and sync paths are blocked on shop hosts, and containers publish only on loopback.
- **Per-shop ecommerce flag:** platform > owner > category precedence (`features.ts:84-90`). It is enforced server-side for both admin (403) and storefront (404) through route gates, and turning it off never deletes data.
- **TLS ask** only allows verified domains of shops that are not deleted (`tls.ts:146-165`).
- **WordPress:**
  - Every REST route requires `manage_options` with nonces.
  - The block sanitizer is an allow-list.
  - Outgoing HTTP uses `wp_safe_remote_*` with redirects off.
  - Media import checks the file is a real image, rejects SVG and renames files randomly.
  - Provider keys use authenticated encryption and are masked.

## 5. Prioritised improvement plan

**P0: before taking money for SoftoSites (about 3-4 days of engineering)**
1. C1: bind SSO and claim identity to the FOSSBilling client ref, and refuse users not created by that path. Turn on email verification in FOSSBilling. Add tests for "email already belongs to someone else".
2. H1–H3: stable idempotency keys per operation, an `activating` state, an idempotent same-shop `attachDomain`, expiry of stale claims, jobs reconciled to the desired state with older jobs superseded, and staff alerts on final failures. Add tests for timeout→retry with a domain, stale suspend after unsuspend, and permanent failure.
3. H4: a status route gate for admin, the token API and AI. Revoke sessions and tokens on terminate.
4. H9: build and pin the fork image by digest. Back up Postgres with `pg_dump` before every deploy and nightly to Drive. Run one restore drill. Set up an uptime check on the app host, a test shop and checkout.
5. M6, M1: limit `/api/softochain/` to the server's IPs, and enforce FOSSBilling staff permissions on `settings_save`.

**P1: before the AI builder (C5) goes public (about 1 week)**
1. H5: the platform AI gateway: key pool, health and circuit breaker, Gemini→Groq failover, atomic per-shop metering wired into every AI call, a global spend cap and kill switch, and cost logging per shop, model and key.
2. M2: a lifetime and daily limit on previews per client, and an atomic guest limit per IPv6 /64.
3. M3, M4, M7: reconcile orphan creates by `project_no`, handle order delete, uncancel and renew, purge expired previews after N days, run the sweeper with a DB advisory lock, prune job and usage tables, and clean up storage on purge.
4. L2: per-purpose derived keys and a rotation path for the shared secret.

**P2: WordPress plugin, before the WP.org submission and Pro sales**
1. H6–H8: Power Mode hardening (multisite, `DISALLOW_FILE_MODS`, off by default), private or encrypted snapshot storage with a total cap and transactional restore, a scoped agent identity, and confirmation steps for payment settings and coupons.
2. M8–M10: integrity checks on manifests (an HMAC over `manifest.json`/`guard.json`), no `maybe_unserialize`, paths re-resolved on restore, `set_time_limit` and background builds (Action Scheduler), and a per-user, atomic usage limiter.
3. The compliance blockers in §3. Regenerate the docs zip and README.

**P3: hygiene.** L1, L3–L10, and the schema uniqueness constraints and indexes (L5).

## 6. Not verified

- Live server state: FOSSBilling email verification, whether Hestia nginx includes `conf.d`, whether certbot renew reloads nginx, current backups. The brief did not allow touching the server.
- Test suites (reasons above). Whether the FOSSBilling API enforces CSRF on admin POSTs. The exact names of FOSSBilling's order events. How storage files behave on shop purge.
- Parts of this review were done by two parallel read-only sub-reviews (FOSSBilling module, WordPress plugins). The key claims were spot-checked against the code:
  - C1, H1–H4, H6, H7 and H8 (the Application Password);
  - the `recordAi` usage;
  - the deploy image and the nginx templates.
