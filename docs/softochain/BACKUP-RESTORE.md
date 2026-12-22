# SoftoSites backup, restore, health and alerts (H9)

Scripts live in `deploy/ops/`. Nothing here has been run on the server; the status of each piece is in "What is tested" at the end.
Config is one file, `/etc/softosites/ops.env` (`chmod 600`, template `deploy/ops/ops.env.example`).

## What is backed up

| Item | How | Where |
|---|---|---|
| Postgres (everything: shops, orders, sessions, softochain tables) | `pg_dump -Fc` inside the DB container (credentials never on a command line) | `db.dump` |
| App data volume `/data`: uploaded files (`FILES_DIR`) **and** `shopnex-secret` (it seals saved provider keys; a restored DB without it cannot unseal them) | `podman volume export` | `data.tar.gz` |
| The env file (optional, `BACKUP_INCLUDE_ENV=1`) | copied | `shopnex.env` |

Each run writes `daily/<UTC timestamp>/` with `SHA256SUMS` and `MANIFEST`. Sunday's set is also copied to `weekly/`.
Retention is **7 daily + 4 weekly** (`KEEP_DAILY`, `KEEP_WEEKLY`), locally and on Drive: the Drive folder is a `rclone sync` mirror of the
local folder, so it holds exactly the same sets. A failed run (empty or non-pg_dump output, corrupt archive, rclone error) exits non-zero,
leaves no half set behind, does not refresh the "last OK" stamp and sends an alert.

The backup contains secrets (the app secret, customer data). Use an rclone **crypt** remote on top of Drive if the Drive account is shared,
and leave `BACKUP_INCLUDE_ENV=0` unless it is.

## Google Drive with rclone (once)

Follow the existing hosting-backup setup (skill "server-cloud-backup-and-restore"): own Google OAuth client with the consent screen **In production**
(a "Testing" app's refresh token dies after 7 days and the nightly upload then fails), one remote per Google account.

```bash
rclone config create gdrive_softosites drive          # browser sign-in on a machine with a browser; copy rclone.conf to the server
rclone config userinfo gdrive_softosites:
echo ok > /tmp/m.txt && rclone copyto /tmp/m.txt gdrive_softosites:softosites-backups/_marker.txt && rclone lsf gdrive_softosites:softosites-backups && rclone deletefile gdrive_softosites:softosites-backups/_marker.txt
```

Then in `ops.env`: `RCLONE_REMOTE=gdrive_softosites`, `RCLONE_PATH=softosites-backups` (the remote name is configurable; empty = local only).

## Install

```bash
cp deploy/ops/ops.env.example /etc/softosites/ops.env && chmod 600 /etc/softosites/ops.env   # fill it
cp deploy/ops/systemd/softosites-*.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now softosites-backup.timer softosites-healthcheck.timer softosites-restore-test.timer
deploy/ops/softosites-cert-hook.sh --install && deploy/ops/softosites-cert-hook.sh --check
```

Try it before trusting the timers: `DRY_RUN=1 deploy/ops/softosites-backup.sh`, then a real run, then `deploy/ops/softosites-restore.sh <set> --verify`.

## Restore

```bash
deploy/ops/softosites-restore.sh --list                          # local sets, and Drive when RCLONE_REMOTE is set
deploy/ops/softosites-restore.sh --fetch daily/20261222T023000Z   # only when the local copy is gone
deploy/ops/softosites-restore.sh /var/backups/softosites/daily/20261222T023000Z --verify   # checksums, dump header, archive test; changes nothing
# Live restore: stops the app, restores DB (--clean) and the data volume, starts the app. Needs the set's timestamp as confirmation:
CONFIRM=20261222T023000Z deploy/ops/softosites-restore.sh /var/backups/softosites/daily/20261222T023000Z --apply
```

Before a live restore, take a fresh backup of the current state if the server still runs, and tell the customers' support channel.

## Restore test (monthly, and after any change to these scripts)

The drill restores the newest set into a throw-away Postgres container, so the live database and volume are never touched.
`softosites-restore-test.timer` runs it on the 1st of each month and alerts on failure. By hand:

1. `deploy/ops/softosites-backup.sh` (or take the latest set; if the local copy is old, `--fetch` one from Drive: that also proves Drive is readable).
2. `deploy/ops/softosites-restore.sh <set> --verify`.
3. `deploy/ops/softosites-restore.sh <set> --apply --to-scratch` must end with `scratch restore OK: N tables`.
4. Once per quarter, a full rehearsal on **staging**: restore with `--apply` on a staging host, open `/admin`, log in, open a shop and an uploaded image, run `curl https://<staging>/api/healthz`.
5. Write the date and the result in the log below.

| Date | Set | Tester | Result |
|---|---|---|---|
| | | | |

## Health and alerts

- `GET /api/healthz` (modules/softochain): `200 {"ok":true}` only when Postgres answers `select 1`; `503 {"ok":false}` otherwise, no detail in the body. The container `HEALTHCHECK` uses it.
- `deploy/ops/softosites-healthcheck.sh` (timer, every minute): admin `/api/healthz`, storefront, the public URL through nginx, certificate expiry
  (`CERT_WARN_DAYS`, default 14), disk usage, and age of the last successful backup (`BACKUP_MAX_AGE_HOURS`). One alert when a problem starts, a repeat every
  `ALERT_REPEAT_MIN` while it lasts, one "RECOVERED" when it ends.
- Alert channel: `ALERT_WEBHOOK_URL` (POST `{"text": "..."}`) and/or `ALERT_EMAIL` (needs `mail` or `sendmail` on the host). Backup and restore-test failures use the same channel.
- Certificates: certbot renews through its own timer; `deploy/ops/softosites-cert-hook.sh --install` adds a deploy hook that runs `nginx -t`, reloads nginx and alerts if
  either fails. `--check` verifies the chain (hook present, `certbot.timer` active, `nginx -t` passes, certificates not near expiry; `RUN_DRY_RENEW=1` also runs `certbot renew --dry-run`).
  acme.sh certificates (the wildcard) reload through the `--reloadcmd` that `deploy/nginx/issue-wildcard-cert.sh` already sets.
- Not covered yet (PLAN.md section 8): Uptime Kuma / GlitchTip, 5xx-rate alerts from nginx logs, FOSSBilling sync failures (the sync script's exit code should be wired to `alert`).

## What is tested

Done in this change (Windows, Git Bash, Podman 5.8): `deploy/ops/tests/ops-selftest.sh` runs the scripts against fake podman, rclone, curl, nginx and real openssl certificates:
backup set contents and checksums, 7/4 retention, Drive mirror, dry-run, failed dump (exit code, alert, no partial set, stamp untouched), restore verify and tamper detection,
live-restore confirmation, healthcheck failure/repeat/recovery and stale-backup detection, certificate expiry, cert hook reload and failure alerts, `--install`/`--check`. shellcheck is clean.

**Not tested:** a real `pg_dump`/`pg_restore` against the production database, a real Google Drive upload (no rclone sign-in here), a real certbot renewal, systemd timers, mail delivery,
anything on server 156.67.26.202. Run the install steps and the restore test above on staging first.
