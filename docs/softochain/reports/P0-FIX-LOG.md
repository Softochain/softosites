# P0/P1/P2 fix log (from ARCHITECTURE-REVIEW-FABLE.md)

Branch `softochain`. One commit per finding. Nothing deployed; the live server was not touched.

How the suites were run (2026-12-22, Windows dev box):
- ShopNex `modules/softochain`: `pnpm test` (node:test + tsx, embedded PGlite). Baseline before fixes: 103/103 pass.
- FOSSBilling module: `SITES_TEST_VENDOR=<scratch vendor> php vendor/bin/phpunit -c tests/phpunit.xml`, PHPUnit 11.5 +
  pimple 3 installed in a scratch folder outside the repo, PHP 8.3. Baseline: 119 tests OK (4 deprecations, pre-existing).

| Finding | Status | Commit | Tests run (real result) |
|---|---|---|---|
| C1 identity binding | done | a5564214 | softochain: 110/110 pass after fix (7 new in identity.test.ts; full suite run showed 109/110 before updating the old super-admin test to send a ref, then that file 2/2); tsc clean. PHPUnit 119 OK (369 assertions). |
| H1-H3 sync (activating state, stale jobs, stable keys, stale claims) | done | 08fb16c9 | PHPUnit 126 OK, 397 assertions (7 new, 3 updated; same 4 old deprecations). softochain: new sync-fixes.test.ts 5/5; full suite with `--test-concurrency=1`: 87/88, the one failure was lifecycle.test.ts dying with no test output while other worktrees were running suites in parallel; that file alone: 28/28. So all 115 tests pass. tsc clean. |
| H9 image pin, backup/restore, healthz + alerting | done (built on fix/h9-deploy-backup by a parallel thread, merged here) | 3f5782c6, 3056ada6 (merge: see below) | After merge into softochain: tsc clean; healthz + routes + sync-fixes 23/23 pass (`--test-concurrency=1`); `bash deploy/ops/tests/ops-selftest.sh` 41 passed, 0 failed. Merged cleanly (routes.ts auto-merged with the H3 change). |
| H4 status gate (admin, token API, AI; revoke on terminate) | done (fix/h4-status-gate, parallel thread) | a27f18ca, merge 5607791a | After merge: tsc clean for rpc, softochain, ai, api, admin-ui. softochain 125/125, rpc 20/20, api 117/117 (all `--test-concurrency=1`). ai 40/41: the failing test is upstream `ai manifest > tables lists every table` (ERR_UNSUPPORTED_ESM_URL_SCHEME: it imports a raw `K:\` path, a Windows-only failure in a file none of our commits touch). Clean merge. |
| H5 AI gateway, per-plan metering, Gemini/Groq key pool | done (fix/h5-ai-pool, parallel thread) | 4628cc10, merge 78fa4fee | Conflict in `modules/softochain/src/lifecycle.ts` imports only (H4 added `isNull` + `session`, H5 added `sql`): kept both. Migration 0065 is unique (softochain ended at 0064). After merge: tsc clean for all 5 packages; softochain 132/132 incl. H9 healthz.test.ts 2/2 (first real run of it); rpc 20/20; api 117/117; ai 69/70 (same upstream Windows-only manifest test); FOSSBilling PHPUnit 126 OK (397 assertions, 4 old deprecations). |
| H6-H8 + WP.org blockers (free plugin) | done (fix/wp-hardening, parallel thread) | 5b7c2007, 8ad522f4, 8342aed4, 7b71e877, merge c273980a | Clean merge (only plugin files and docs/softochain/reports/wp-plugin). Plugin PHPUnit against the disposable site K:/wp-test (its plugin copy matches the merged code; checked with diff): 70 tests, 324 assertions, 3 skipped, 0 failures, run with `php -d memory_limit=1G vendor/bin/phpunit`. With the default 128M the full run dies in WooTest::test_ecommerce_plan_creates_store_and_undo (memory exhausted in core class-wp-theme-json.php); that test alone passes. The pro plugin has no tests. |
| M6 nginx allow-list on `/api/softochain/` (platform host) | done (fix/p1-billing) | 08b17b3f | nginx-scripts.test.ts 15/15 (2 new: exact allow/deny block before the `/api/` regex, shop subdomains still 404; empty, `0.0.0.0/0`, `::/0`, `all`, malformed and injected values refused with nothing written or reloaded). Fake nginx only; not run against a real nginx. |
| M1 Sites staff permissions | done (fix/p1-billing) | f9f00d3c | PHPUnit 130 OK (417 assertions); the 4 new tests fail without the fix. |
| M3 reconcile lost creates by project_no | done (fix/p1-billing) | add454b0 | PHPUnit 137 OK (463 assertions); new ServiceReconcileTest 7 tests (5 errors + 1 failure without the fix). Node lookup test in lifecycle/routes. |
| M4 rest: order delete, uncancel, renew | done (fix/p1-billing) | 5254fc5a | PHPUnit 147 OK (508 assertions); new ServiceOrderLifecycleTest 10/10 fail without the fix. softochain full suite 137/137 (tsx, default concurrency, 539 s), tsc clean. |

## Notes per finding

### C1
- New table `softochain_identities(user_id PK, owner_ref UNIQUE)` (migration 0064, with a backfill from existing
  `softochain_shops.owner_ref/owner_user_id`, oldest shop wins).
- `resolveOwner` replaces `ensureUser`: ref → bound user; else an email that already exists is a 409; else create + bind.
- SSO signs in only the shop's bound owner; the PHP module now sends `ref` in the token.
- Owner decision left open (safe default): FOSSBilling "require email verification" is a server setting; not changed
  (server out of scope). With C1 in place it is defence in depth, no longer the only barrier.

### H1-H3
- H1: a paid order now sets the project to `activating`. It becomes `live` only when ShopNex confirms the activation.
  A sync that fails for good keeps `activating`, writes `sync_error` (shown in the admin project list, with a new
  status filter option) and logs "FAILED FOR GOOD, needs staff". SSO into the builder still works while activating.
- H2: every state change (activate/suspend/unsuspend/terminate, order hooks and admin buttons) bumps
  `sites_project.sync_seq` and supersedes older pending/failed state jobs (status `superseded`). The cron also drops a
  job whose action no longer matches the status. Unsuspend applies only to a suspended project (also M4); suspend does
  nothing on a deleted one.
- H3: activation uses one key, `activate-<project>-<order>`, stored in `sites_job.idem_key` and reused by every retry
  (old queued jobs fall back to `job-<id>`). On an older server, a 409 "already added this domain" is accepted when
  the shop reads back as active. On ShopNex: `attachDomain` returns the existing row for the same shop instead of a
  conflict; a status-0 idempotency claim older than 60 s (`IDEMPOTENCY_LEASE_SECONDS`) is released; "still running"
  is now 503 + Retry-After 5 (retryable) instead of a final 409.
- Schema: new columns are added by `upgradeSchema()` (probe, then ALTER). It runs on install, on the module's
  `update()`, and once per process at cron. No manual migration is needed on the server.
- Line endings: C1 had first been committed with CRLF line endings; it was amended to LF (content unchanged) before
  any push.

### Integration (softochain)
- Parallel branches merged with `--no-ff`, re-tested after each merge, in order: fix/h9-deploy-backup (9299f357, clean),
  fix/h4-status-gate (5607791a, clean), fix/h5-ai-pool (78fa4fee, one import conflict), fix/wp-hardening (c273980a, clean).
  LF line endings checked on every merged file. Worktrees K:/SoftoSites-wt-* removed after the merges.

### M6, M1, M3, M4 (fix/p1-billing, 2026-12-22)
- M6: `softosites-install-base.sh` renders `allow` lines from `PROVISION_ALLOW_IPS` (required; IPv4/IPv6, optional CIDR,
  `/0` refused) then `deny all` in an exact `location /api/softochain/` on the platform host only. Other locations are
  unchanged. On deploy, set `PROVISION_ALLOW_IPS` in nginx.env (example: `127.0.0.1 ::1 <server IP>`).
- M1: `settings_save`, `test_connection` and `plan_products_create` need `manage_settings`; suspend/unsuspend,
  feature override, preview extension and job retry need the new `manage_projects` ("Manage sites"). Fails closed if the
  Staff service is missing. Super admins and cron are not affected (FOSSBilling bypass).
- M3: a create with an unknown outcome (timeout, 5xx, lost answer, empty id) or a 409 keeps a hidden `deleted` marker
  row and queues `reconcile_create` after 10 minutes: ShopNex is asked by project number
  (new signed `GET /shops/by-project/{no}`) and the shop is deleted only while it is still a preview; anything else is
  flagged to staff, never deleted. A 409 gives the customer a fresh number at once. Cron also links a paid project with
  no shop id to the shop under its number, or flags it.
- M4: new hooks `onAfterAdminOrderDelete` (= cancel), `onAfterAdminOrderUncancel` (new ShopNex
  `POST /shops/{id}/restore`; `activating` until confirmed, a never-activated shop is activated after the restore, a
  purged one is flagged), `onAfterAdminOrderRenew` (suspended -> live, failed activation retried, terminated flagged).
  On deploy, re-activate the Sites module (or rescan hooks) so FOSSBilling registers them.
- The user-level git `commit-msg` hook on this box strips `Co-Authored-By` trailers, so these commits do not carry it.

### Still open from the review
- C1 follow-up: turn on email verification in FOSSBilling (server setting, owner's call; not changed).
- P1: M2 (preview limits per client and per IPv6 /64), M7 (purge expired previews, sweeper advisory lock, prune
  job/usage tables, storage cleanup), L2 (per-purpose derived keys, secret rotation): in progress on fix/p1-shopnex.
- P2: M8-M10 (manifest HMAC, no maybe_unserialize, re-resolved restore paths, set_time_limit and background builds,
  per-user atomic usage limiter).
- P3: L1, L3-L10, L5 schema uniqueness constraints and indexes.
- Ops: the H9 scripts and image pin are in the repo only; nothing was installed on the server.
