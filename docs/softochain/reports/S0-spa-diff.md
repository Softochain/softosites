# S0 — storefront source vs live `spa/` (read-only check)

Run: 2026-12-17, ~17:00–17:30 Bangladesh time. Server side was **read-only** (`ssh ... find/sha256sum/stat/grep` only; nothing written, moved or deleted there).
Nothing was modified, committed, stashed or reset in `K:\softochain-storefront`.

## Verdict

**Yes — the working tree is what is live, for everything that was in the tree at 16:06 today.**

1. The build that already sits in the repo (`K:\softochain-storefront\web\build`, built 2026-12-17 16:06 Dhaka, `_app/version.json` = `{"version":"1797501898642"}` = 2026-12-17 10:04:58 UTC) is **byte-identical to live `spa/`**: all **801 of 801** non-`.br/.gz` files in it have the same SHA-256 as the live file of the same path.
2. Live has **104 extra files**, all under `_app/immutable/` (72 `nodes/`, 30 `chunks/`, 2 `entry/`), all dated 2026-12-17 09:30 server time (an earlier release). They are old hashed assets that were left behind because deploys copy over the folder; they reference only each other (`entry/app.Cdkkn3Q7.js`, `entry/start.CAXwTLtP.js`), while the current `200.html` loads `entry/app.kNMJ5VzO.js` / `start.CcaCLlDO.js`. Harmless leftovers (they also keep open browser tabs from the previous release working). No non-asset file exists only on the server, so **no sign of hand-edited HTML/JS on the server**.
3. Every dirty source file under `web/src`, `web/static`, `web/knowledge`, `web/scripts`, `web/svelte.config.js`, `package*.json` is **older than that 16:06 build**, except **three files edited after the live deploy** (see below). So live = HEAD + the uncommitted changes as they were at 16:06.

## What differs (and why)

| Item | Detail |
|---|---|
| Edited **after** the live build (NOT live) | `web/src/routes/client/+page.svelte` (17:28, +123/-59: SC Panel SSO popup flow, `DirectWalletPayCard`/`EmailVerificationCard` imports), `web/src/routes/client/invoices/+page.svelte` (17:25, +8), `web/src/routes/client/invoices/[hash]/+page.svelte` (17:25, 76 lines changed). Someone is actively working on these right now. They are the files to avoid touching or to coordinate on. |
| Live-only `_app/immutable/*` (104 files) | Previous release leftovers, see above. Safe to remove only with the owner's explicit yes (AGENTS.md §4). |
| Repo-wide dirty state | 259 entries at start (156 modified + 103 untracked), 260 when finished (another file appeared while this ran — not caused by this task). `docs/status/*` (28), `web/static` (93), `web/src` (72: 61 M + 11 ??), `web/knowledge` (9), `web/scripts` (5), `fb-module/Spa` (10), `deploy/nginx` (5), others. Only `web/` affects the SPA bundle. |
| Branch / HEAD | `feat/jointlypress-licenses` @ `4c7ca32e82e4689d10955df35899406048792882` (2026-12-12 02:58 +0600, "feat(messenger): connect SoftoChain Messenger AI and all 8 pages with Telegram sync"). Live is therefore **6 days of uncommitted work ahead of the last commit**: any `git checkout`/`reset`/`stash` in that tree would silently lose what customers see now. |
| Untracked **and live** | `web/src/routes/client/{ai-access,reseller,servers}/`, `routes/oauth/` (live has `oauth/authorize.html`), `DirectWalletPayCard.svelte` (live has `assets/DirectWalletPayCard.DEpZVy-i.css`), `EmailVerificationCard.svelte`, `lib/{email,webmcp}.ts`, `data/{socials,vpsCatalog}.ts`, `vpsTiers.json`. All of these are in the live build but exist in no commit. |

## Method and numbers

- Build: copied `web/` (excluding `node_modules`, `build`, `.svelte-kit`, tarballs, lighthouse dumps; 712 files) to `C:\Temp\s0-build\web` with `robocopy`, junctioned `node_modules` read-only, ran `BASE_PATH='' npm run build` (the root-SPA build per `deploy/build.sh ""`; the same `prebuild`/`build` scripts incl. `precompress.mjs`). Result: exit 0, 16 min 9 s vite build, KB validation `13 categories, 45 articles` OK, 607 assets precompressed.
- Hashes: `find ... ! -name '*.br' ! -name '*.gz' | sha256sum` on live (905 files) and on the builds (801 files each).

| Comparison | Only in A | Only in B | Identical | Differ |
|---|---|---|---|---|
| live (905) vs **repo `web/build`** (801) | 104 | 0 | **801** | **0** |
| live (905) vs **fresh temp build** (801) | 245 | 141 | 550 | 110 |
| repo `web/build` vs fresh temp build | 141 | 141 | 550 | 110 |

- **Why the fresh build differs although the source is the same:** Svelte scoped-CSS class hashes (`svelte-c6tp9m` vs `svelte-wuc205`) and head hashes depend on the file path (`K:\softochain-storefront\web` vs `C:\Temp\s0-build\web`), which then changes every chunk/asset file name and the minifier's variable naming. After normalising hashes, the file set is identical (705 logical files in each, 0 missing either way; 114 prerendered HTML pages in all three: live, repo build, fresh build). 552 of 705 logical files are textually equal after normalising; the other 153 differ only by minifier renaming (e.g. `a as o` vs `a as s`) and `svelte-<hash>` ids — spot-checked `nodes/10` and `nodes/37`. So the fresh build confirms the same routes and code but **cannot be a byte-exact proof**; the byte-exact proof is item 1 (repo `web/build` == live).
- A truly reproducible check needs building at the same path (`K:\softochain-storefront\web`) which would write `.svelte-kit/` and `build/` inside the repo, so it was not done. Not verified: byte-reproducibility of `web/build` from the current tree, and that the tree has not drifted since 16:06 other than the three files named above (checked by mtime only, `find -newer`; a second `find` over the whole repo timed out and was not repeated).
- Also not verified: the PHP side (`fb-module/Spa` has 10 dirty files, `fb-module/Project` 2) vs live `modules/` — outside S0's SPA scope; compare before any module work.

## Consequences for S4

- Work on `feature/sites` created from `HEAD` (`4c7ca32`) does **not** contain the 259 uncommitted changes, so a build from that branch will **not** equal live (it lacks ai-access, reseller, servers, wallets, SEO/static content, etc.). A deploy of the branch as-is would remove live features. Before any deploy: either the owner/another engineer commits the live tree first and `feature/sites` is rebased on it, or the S4 patch set is applied on top of the working tree as a patch file (`PATCHES.md` list). S4 pages themselves are additive; the shared files (sidebar `AccountPortalSidebar.svelte`, client home `routes/client/+page.svelte`) are **dirty in the main tree**, so the patch must be re-applied after that tree is committed.
- Recommend: snapshot the current live `spa/` (it equals `web/build`) as the rollback target and have the owner commit the working tree before S7/S8.

Artifacts (outside the repo): `C:\Temp\s0-build\out\{live,local,repobuild}.txt` (hash lists), `cmp_*.txt`, `liveonly.txt`, scripts `cmp.py`, `norm.py`, build log `C:\Temp\s0-build\build.log`.
