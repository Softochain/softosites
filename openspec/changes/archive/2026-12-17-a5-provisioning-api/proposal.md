## Why
PLAN item **A5**. FOSSBilling's `Sites` module creates, activates, suspends and deletes shops over HTTP. The contract is
`docs/softochain/contracts/provisioning-api.md` (v1, written by the S3/S4 engineer); this change implements it.

## What changes
- `/api/softochain/*` Hono routes: HMAC-SHA256 signing with timestamp window (300 s), nonce replay store (10 min),
  `Idempotency-Key` on every POST/DELETE (24 h), error shape `{error:{code,message,fields?}}`.
- Endpoints: `POST /shops`, `GET /shops/{id}`, `POST /shops/{id}/claim|activate|suspend|unsuspend|terminate|plan|extend-preview`,
  `POST|GET|DELETE /shops/{id}/domains[/{domain}]`, `GET /shops/{id}/usage`, `DELETE /shops/{id}`, `GET /health`.
- Test vector from the contract must reproduce exactly.

## Core patch? Yes, one line: mount the routes in `modules/api/src/app.ts` (+ workspace dependency). Logged.
## Mocked / not available here: the Cloudflare/Caddy side; the DNS A-record value comes from `SOFTOCHAIN_SERVER_IP`.
