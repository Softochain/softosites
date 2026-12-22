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

### WordPress P2 (fix/wp-p2, M8-M10, L9)
- M9: `Runtime::extend()` raises time/memory limits for long requests; `POST /jobs` and `GET /jobs/<id>` run builds in the
  background (Action Scheduler, WP-Cron fallback, owner-only, pruned after 1 day); a failed `build-site` is rolled back
  through History and the error says so.
- M10: per-user, per-day usage limiter with an atomic reserve (INSERT ... WHERE NOT EXISTS + conditional UPDATE);
  slot released when the provider call fails; the repair call takes a second slot.
- L9: no hard-coded crypto key (empty key without `wp_salt`, openssl result checked); Pro guard 1.2.0 recovery key now
  travels in the URL fragment and is POSTed, so it stays out of access logs.
- M8: already covered by H6-H8 (sealed manifests, `safe_unserialize`, `safe_target`, guard path MAC); no
  `maybe_unserialize` in the code. Admin UI: `max_days` setting added; MCP endpoint text corrected.
- Code style: CRLF to LF, `.gitattributes`; phpcs WordPress standard free 0 errors / 9 warnings, pro 0 errors / 12 warnings
  (reserved-word names, `proc_open`).
- Tests (real WP on SQLite): 80 tests, 362 assertions, 3 skipped, 0 failures (70 earlier + 10 new in P2Test). Plugin Check
  (free): 0 errors. Both zips rebuilt, lint clean on 55 PHP files, installed with wp-cli; guard 1.2.0 recovery page
  renders the form and a wrong key returns 403.
- Not verified: the limiter on real MySQL (tested on SQLite only); admin-UI polling of `/jobs/<id>` (REST only);
  Pro phpcs run is separate from PHPUnit (Pro has no PHPUnit suite here). Nothing deployed.

### Still open from the review
- P0 #5: M6 (nginx: allow only 127.0.0.1 and the server IP on `/api/softochain/`) and M1 (enforce FOSSBilling staff
  permissions on `settings_save`). Not started.
- C1 follow-up: turn on email verification in FOSSBilling (server setting, owner's call; not changed).
- P1: M2 (preview limits per client and per IPv6 /64), M3 (reconcile orphan creates by project_no), M4 rest (order
  delete, uncancel, renew; the unsuspend-only-from-suspended part is done in H1-H3), M7 (purge expired previews, sweeper
  advisory lock, prune job/usage tables, storage cleanup), L2 (per-purpose derived keys, secret rotation).
- P3: L1, L3-L8, L10, L5 schema uniqueness constraints and indexes.
- Ops: the H9 scripts and image pin are in the repo only; nothing was installed on the server.
