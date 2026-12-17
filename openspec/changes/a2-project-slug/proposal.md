## Why
PLAN item **A2**. Core makes a random slug (`shop-4f2a9c1e`). Previews must be at `p<project_no>.<ROOT>` (project number
from FOSSBilling) and a paid shop may choose a name.

## What changes
- Provisioning in `modules/softochain` creates the shop itself (shop row, default menu, Online Store channel, no owner
  until claimed) with slug `p<project_no>`; activation may rename to a chosen free subdomain.
- Slug rules: `[a-z0-9-]{3,40}`, not reserved (`RESERVED_SLUGS`), not taken; a clash is a 409.

## Core patch? No. The shop is created by the new module with core's exported helpers.
