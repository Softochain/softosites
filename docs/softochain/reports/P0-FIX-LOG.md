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
- Parallel branches merged with `--no-ff`, re-tested after each merge: fix/h9-deploy-backup (clean merge).
- Still open on their own threads when this was written (no commits yet beyond a5564214): fix/h4-status-gate,
  fix/h5-ai-pool, fix/wp-hardening.
