# deploy/ops: image, backups, health, alerts

See `docs/softochain/BACKUP-RESTORE.md` for backup, restore, health and alert operation. This file covers the image and deploying it.

## The image

`deploy/Containerfile.softosites` builds the SoftoChain fork (including `modules/softochain`) without Caddy: the host nginx is the proxy (`PROXY=none`,
admin on 3001, storefront on 4321). Upstream's `ghcr.io/shopnex-ai/shopnex` images do **not** contain the SoftoChain code; do not deploy them.

- CI: `.github/workflows/softosites-image.yaml` builds on every push to `softochain` and pushes `ghcr.io/softochain/softosites:<sha12>` (and `softochain-<sha12>`). No `latest`.
  The run summary prints the digest.
- By hand: `deploy/ops/build-image.sh [--push]` (refuses a dirty tree for a push; `ALLOW_DIRTY=1` for a local `-dirty` build).

## Deploying

1. Pick the tag from the CI summary (or `git rev-parse --short=12 HEAD` of the commit that built).
2. **Backup first:** `deploy/ops/softosites-backup.sh` (the pre-deploy dump; migrations run on container start, `pnpm db:migrate` in `deploy/start.sh`).
3. `SOFTOSITES_TAG=<sha12> podman compose -f deploy/compose.softosites.yml --env-file /etc/softosites/shopnex.env up -d`
   or, for the plain `podman run` of `deploy/nginx/README.md`, use `ghcr.io/softochain/softosites:<sha12>` as the image. Prefer pinning by digest: `ghcr.io/softochain/softosites@sha256:...`.
4. `deploy/ops/softosites-healthcheck.sh` (expects `/api/healthz` 200, storefront up).
5. Roll back by deploying the previous tag; if a migration was destructive, restore the pre-deploy backup instead.

`SOFTOSITES_TAG` has no default in the compose file, so an unset tag fails instead of pulling something unexpected.

## Files

| File | Purpose |
|---|---|
| `build-image.sh` | build/push the image tagged with the git SHA |
| `softosites-backup.sh` / `softosites-restore.sh` / `restore-test.sh` | backup with retention and Drive sync, restore, monthly restore drill |
| `softosites-healthcheck.sh` | cron/timer healthcheck with alerts |
| `softosites-cert-hook.sh` | certbot deploy hook (nginx test + reload + alert) and renewal-chain check |
| `lib.sh`, `ops.env.example`, `systemd/` | shared helpers, config template, timers |
| `tests/ops-selftest.sh` | self-test with fakes (`bash deploy/ops/tests/ops-selftest.sh`) |
