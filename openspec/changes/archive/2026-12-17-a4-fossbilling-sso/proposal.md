## Why
PLAN item **A4**. The customer clicks "Open builder" in FOSSBilling and must land in the ShopNex admin signed in, with no
second password. Contract: `docs/softochain/contracts/provisioning-api.md` §5.

## What changes
- `GET /api/sso/fossbilling?token=&next=`: verifies `base64url(payload).base64url(HMAC_SHA256(secret, base64url(payload)))`,
  `exp - iat = 60`, not expired, `jti` unused (stored until `exp`), shop known, owner email matches the shop's owner.
- Creates the user when missing (trusted sign-up, no extra shop), makes them the shop owner, creates a Better Auth
  session with the shop as the active shop, sets the session cookie, redirects to `next` (only `/admin...` or
  `/builder/<slug>...`).

## Core patch? No (new module route mounted with the others).
