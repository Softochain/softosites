## 1. Tasks
- [x] 1.1 Schema + migration for `softochain_shops` — test: migration applies on a fresh embedded DB
- [x] 1.2 Lifecycle service (create/activate/suspend/unsuspend/terminate/extend/expire) — unit tests on every transition and illegal transition
- [x] 1.3 `shop.storefront-gate` hook in tenancy `resolve.ts` + module listener — test: suspended/expired/lapsed trial refused, active/trial served
- [x] 1.4 Storefront API 403 with reason + template page — test: HTTP 403 body, rendered page text (screenshot not required: no design change beyond a static message page; HTML captured in the report)
- [x] 1.5 Sweeper — test: expires only lapsed trials
