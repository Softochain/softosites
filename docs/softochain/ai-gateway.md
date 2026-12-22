# SoftoSites AI gateway (H5)

How every AI run is limited and metered, and how the platform's own AI keys are used. Code:
`modules/ai/src/platform/` (key pool, provider clients, gateway), `modules/ai/src/meter.ts` (the `ai.meter` hook),
`modules/softochain/src/ai-meter.ts` (the plan limits behind it).

## Every AI run

`generations.run` (the one place ShopNex runs an AI capability, whoever answers) calls the `ai.meter` hook:

1. `reserve`, before the provider is called. SoftoChain takes one unit of the shop's daily limit for the plan
   (`plans.ts`: `aiEditsPerDay`, or `aiBuildsPerDay` for a whole-site build) in one conditional upsert
   (`… ON CONFLICT DO UPDATE SET ai_edits = ai_edits + 1 WHERE ai_edits < cap RETURNING`), so two runs at once can't
   both take the last unit. At the cap the run is refused with `LIMIT_REACHED` (422) and no provider is called.
2. `settle`, after an answer: the tokens are added to `softochain_usage.ai_input_tokens` / `ai_output_tokens`.
3. `release`, when the call failed: the unit is given back.

A shop with no `softochain_shops` row is not a SoftoChain shop: not limited, not recorded. Runs from the admin are
always `edit`; only server code (the C5 builder) can pass `kind: 'build'`.

## SoftoSites AI: the platform key pool

A shop that has not saved a key of its own in Settings → AI gets "SoftoSites AI" as its built-in provider when the
server has platform keys. (A shop that saved a key and turned AI off gets nothing, as before.) One call goes:

kill switch → global budget → Gemini keys round-robin → Groq keys round-robin → error.

- A key that answers **429** cools down for `Retry-After`, or `SOFTOSITES_AI_COOLDOWN_SECONDS` (60 s).
- A **429 that says the quota is spent** (per day, `RESOURCE_EXHAUSTED`, billing) cools down for
  `SOFTOSITES_AI_QUOTA_COOLDOWN_SECONDS` (1 h).
- **5xx, timeouts and network errors** count towards a circuit breaker: 3 in a row open that key for 2 minutes.
- **401/403** sets the key aside for 24 h (revoked or wrong key).
- **400** (the request itself) is not retried on other keys of the same provider; the next provider is tried.
- The same call moves on to the next key at once, so a cooling key costs the shop nothing.
- Nothing left: staff see "SoftoSites AI is busy right now. Try again in a few minutes." (`PROVIDER_FAILED`).

Images: the platform models are called text-only, so `product.image_alt` is refused with SoftoSites AI (alt text
written without seeing the image would be invented). A shop's own Claude/OpenAI key still does it.

Cost attribution: the generation row keeps the shop, and `usage.model` reads `gemini-2.5-flash (gemini#2)`: the model
and the key's label. Per-key counters (requests, successes, failures, tokens, cool-down) are in
`platformAi().usage().keys`. Keys are never logged, stored or returned; only their labels (`gemini#1` is the first key
in `SOFTOSITES_AI_GEMINI_KEYS`).

## Environment

| Variable | Default | What |
|---|---|---|
| `SOFTOSITES_AI_GEMINI_KEYS` | none | Gemini API keys, comma or newline separated. Tried first. |
| `SOFTOSITES_AI_GROQ_KEYS` | none | Groq API keys, same format. Used when no Gemini key could answer. |
| `SOFTOSITES_AI_GEMINI_MODEL` | `gemini-2.5-flash` | Model for every Gemini key |
| `SOFTOSITES_AI_GROQ_MODEL` | `llama-3.3-70b-versatile` | Model for every Groq key |
| `SOFTOSITES_AI_DISABLED` | off | `1`/`true`: kill switch, no platform AI call is made (shops' own keys still work) |
| `SOFTOSITES_AI_DAILY_REQUEST_CAP` | none | Platform AI calls per UTC day, all shops together |
| `SOFTOSITES_AI_DAILY_TOKEN_CAP` | none | Tokens (in + out) per UTC day, all shops together |
| `SOFTOSITES_AI_MONTHLY_TOKEN_CAP` | none | Tokens per calendar month (UTC), all shops together |
| `SOFTOSITES_AI_COOLDOWN_SECONDS` | 60 | Cool-down after a 429 without `Retry-After` |
| `SOFTOSITES_AI_QUOTA_COOLDOWN_SECONDS` | 3600 | Cool-down after a spent quota |

No keys set: SoftoSites AI is off and shops see AI only with their own key or an app, as before. The environment is
read once per process; restart to apply a change.

## Limits of this version

- The pool's health and the global caps live in the process. With several app processes each has its own counters
  (a cap of N per day becomes N per process), and a restart resets them. Per-shop limits are in the database and hold
  across processes. A shared counter (a table or Redis) is the next step if the app runs more than one process.
- No optional Claude call for the first full build yet: that belongs with the C5 builder.
