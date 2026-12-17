## Why
PLAN item **A3**. Plans (business, store, store_pro) and the 24 h trial must cap products, staff, custom domains and AI
use per day, or a cheap plan can cost unlimited AI money.

## What changes
- `plans.ts` in the new module: one table of limits per plan (+ trial); values are placeholders until the owner sets
  prices (PLAN §6, "needed from owner").
- Enforcement through a kit hook `shop.limit` that core services call before adding a product, staff member or custom
  domain; the module listens. A shop with no softochain row is unlimited (single-shop and non-SoftoChain installs).
- AI use counters per shop per day (`softochain_usage`) with `recordAi()`/`assertAiAllowed()`; exposed by the usage API.

## Core patch? Yes, one hook call at each of three points (products, staff, domains); logged in PATCHES.md.
