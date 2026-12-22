# P0/P1/P2 fix log (from ARCHITECTURE-REVIEW-FABLE.md)

Branch `softochain`. One commit per finding. Nothing deployed; the live server was not touched.

How the suites were run (2026-12-22, Windows dev box):
- ShopNex `modules/softochain`: `pnpm test` (node:test + tsx, embedded PGlite). Baseline before fixes: 103/103 pass.
- FOSSBilling module: `SITES_TEST_VENDOR=<scratch vendor> php vendor/bin/phpunit -c tests/phpunit.xml`, PHPUnit 11.5 +
  pimple 3 installed in a scratch folder outside the repo, PHP 8.3. Baseline: 119 tests OK (4 deprecations, pre-existing).

| Finding | Status | Commit | Tests run (real result) |
|---|---|---|---|
| C1 identity binding | done | (this commit) | softochain: 110/110 pass after fix (7 new in identity.test.ts; full suite run showed 109/110 before updating the old super-admin test to send a ref, then that file 2/2); tsc clean. PHPUnit 119 OK (369 assertions). |

## Notes per finding

### C1
- New table `softochain_identities(user_id PK, owner_ref UNIQUE)` (migration 0064, with a backfill from existing
  `softochain_shops.owner_ref/owner_user_id`, oldest shop wins).
- `resolveOwner` replaces `ensureUser`: ref → bound user; else an email that already exists is a 409; else create + bind.
- SSO signs in only the shop's bound owner; the PHP module now sends `ref` in the token.
- Owner decision left open (safe default): FOSSBilling "require email verification" is a server setting; not changed
  (server out of scope). With C1 in place it is defence in depth, no longer the only barrier.
