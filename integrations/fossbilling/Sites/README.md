# FOSSBilling module `Sites` (SoftoSites)

AI website and store builder for the SoftoChain customer dashboard. Targets FOSSBilling 0.8.9 (PHP 8.3+).
Additive only: its own tables (`sites_project`, `sites_usage`, `sites_job`), no edits to FOSSBilling core, to other
modules, to existing tables or to existing products. Off by default.

Contracts: `docs/softochain/contracts/provisioning-api.md` (module to ShopNex, HMAC) and
`docs/softochain/contracts/sites-client-api.md` (SPA to module).

## What it does

| Area | Detail |
|---|---|
| Client API `/api/client/sites/*` | `flag`, `get_list`, `get`, `plans`, `create_preview`, `sso_link`, `domain_check`, `domain_attach`, `domain_status`, `usage`, `rename`, `delete_preview`, `claim` |
| Guest API `/api/guest/sites/*` | `flag`, `plans`, `create_preview` (Turnstile, 3 per IP per day) |
| Admin API `/api/admin/sites/*` | `project_list/get/suspend/unsuspend/extend_preview`, `settings_get/save`, `test_connection`, `plan_products_create`, `job_list/retry` |
| Admin pages | Order menu: **Websites (Sites)**; System menu: **Sites Settings** |
| Events | `onAfterAdminOrderActivate/Suspend/Unsuspend/Cancel/Delete/Uncancel/Renew`, `onBeforeAdminCronRun`. Delete ends the site like a cancel. Uncancel restores a terminated site on ShopNex (`activating` until ShopNex confirms; a site cancelled before it was ever activated is activated after the restore; a purged one is flagged in `sync_error`). Renew brings back a suspended site, retries an activation that failed for good, and flags a terminated one for staff. After upgrading the module, re-activate it (or rescan hooks) so FOSSBilling registers the new hooks. Each hook is wrapped: any failure is logged and never reaches FOSSBilling. A failed ShopNex call is stored in `sites_job` and retried by cron (1, 5, 15, 60, 360 minutes, 8 attempts) |
| Reconcile (M3) | A create whose outcome is unknown (timeout, 5xx, lost answer, or a project number ShopNex already has) keeps its row as a hidden `deleted` marker and queues a `reconcile_create` job. 10 minutes later cron looks the number up on ShopNex and deletes the shop if it is still a preview; any other shop is left alone and flagged in `sync_error`. Cron also links a paid project without a shop id to the shop under its project number (and reruns an owed activation), or flags it. A refusal from ShopNex (4xx other than 409) still removes the row |
| Safety | Off by default. `enabled` + ShopNex URL + secret + client rollout (`allowlist` default, or `everyone`). Every client call re-checks the flag and loads projects by id **and** session client id |

## Install (staging first, then live; see DETAILED-PLAN section 4)

1. Back up: `mysqldump softoboss_fossbilling` and a tar of `modules/`.
2. Copy this folder to `<fossbilling>/modules/Sites` (without `tests/`). `php -l` every file.
3. Admin, Extensions, activate **Sites**. This creates the three tables (idempotent `CREATE TABLE IF NOT EXISTS`). The flag is still off.
4. Admin, System, **Sites Settings**: set the ShopNex URL (an origin such as `https://app.softochain.com`) and the shared
   secret (24+ characters, same value as `SOFTOCHAIN_SHARED_SECRET` in ShopNex). Press **Test connection**.
5. Press **Create plan products**. This creates three hidden, disabled custom products (config `sites_plan`) without a
   price, through the normal admin product API; nothing existing is touched. Set prices and enable them under Products.
6. Turn on **Sites is on** with rollout **Only the client ids below** and add the owner's client id. Then the beta clients.
   Only when everything is verified switch the rollout to **Every customer**.

Settings are stored encrypted by FOSSBilling (extension config `mod_sites`); the secret is never shown again (the page
only says "set"). Nothing secret is in this repository.

## Go-live link between cart and module

The SPA adds a plan product to the normal cart with `sites_project_id` in the item config. When the order is activated
the hook loads the order, checks that the product has `sites_plan`, that the project belongs to the **order's client**
and that it has no other live order, makes the project live and calls ShopNex `activate`. A cart parameter pointing at
somebody else's project is ignored and logged.

## Rollback

* Flag off (Sites Settings) or deactivate the module in Extensions: all `/api/*/sites/*` calls stop, the dashboard looks
  as before. Tables and data stay (deactivate does not drop them).
* Full removal is deliberate and manual: `DROP TABLE sites_job, sites_usage, sites_project;` after exporting them.

## Tests

```
SITES_TEST_VENDOR=/path/to/vendor vendor/bin/phpunit -c tests/phpunit.xml
```

`vendor` needs `phpunit/phpunit` 11 and `pimple/pimple` 3 (install anywhere outside the repo; nothing is vendored here).
The suite uses an in-memory SQLite database and a simulated ShopNex that checks the HMAC contract independently.
`tests/e2e/` holds the mock ShopNex used for the container run against a real FOSSBilling 0.8.9.
