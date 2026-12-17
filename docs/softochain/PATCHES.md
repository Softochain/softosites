# Core patches to ShopNex

Every change to upstream ShopNex files (outside new modules, new apps and docs/softochain/) is listed here so
upstream releases stay mergeable. Base: upstream tag v0.19.0.

| Date | Files | PLAN item | Why it could not be an app or module |
|---|---|---|---|
| 2026-12-16 | CLAUDE.md | — | Added the SoftoChain fork section at the top |
| 2026-12-17 | templates/storefront/scripts/themes.mjs | S1 | Windows dev: Tailwind CLI spawn needed `.cmd` + shell (`spawn ... ENOENT`). Guarded by `process.platform === 'win32'`, no effect on Linux |
