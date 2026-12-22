# Visual theme editor: audit against Shopify Online Store 2.0

Date: 2026-12-23 · Branch `feat/visual-editor` (from `softochain` @ fc883131)

Scope: `apps/admin-ui/src/screens/online-store/themes/[id]/*`, the theme format
(`packages/storefront-sdk/src/theme.ts`), the preview protocol
(`packages/storefront-sdk/src/theme-preview.ts`), the theme module (`modules/theme`)
and the Liquid renderer (`templates/storefront/src/core/{liquid,theme}.ts`).
Every finding below was read from the code on this branch. Nothing was taken on trust.

## What already matches OS 2.0

| Shopify OS 2.0 | SoftoSites today | Where |
| --- | --- | --- |
| Sections + blocks sidebar, drag to reorder, hide, remove | Yes (dnd-kit, eye toggle, remove, "Add" menu) | `section-list.tsx` |
| Section/block settings panel (text, textarea, color, range, select, checkbox, image, collection, url, code) | Yes, grouped into collapsible groups | `setting-fields.tsx` |
| Section groups (header/footer) on every page | Yes. `static` page holds group sections; the theme fixes them (they can't be added) | `theme.ts` `resolveGlobalSections` |
| Live preview iframe of the real storefront | Yes. A signed 1-hour preview token renders the draft server-side | `preview-frame.tsx`, `modules/theme/src/preview.ts` |
| Click an element in the preview to select it | Yes. Clicks map `data-section-id` / `data-block-id` to the sidebar; the selection gets an outline and scrolls into view | `theme-preview.ts` |
| Desktop / mobile preview | Yes (mobile = 390 px frame) | `theme-header.tsx` |
| Autosaved draft, publish, discard | Yes. 700 ms debounce to `themes.saveDraft`; publish copies draft→published under an advisory lock; discard resets to published | `theme-editor.tsx`, `themes.ts` |
| Page cache purge on publish | Yes. `purgeStorefront(shopId)` runs after every successful admin write | `modules/rpc/src/storefront-purge.ts` |
| Theme settings and style presets | Yes | `style-picker.tsx` |
| Edit code (Liquid/assets) with its own draft and publish | Yes | `code/theme-code.tsx` |
| Theme library: duplicate, rename, theme store | Yes | `themes.router.ts` |
| Preview any page type | Partly. The picker offers home/collection/product/page/404 with catalog items | `preview-pages.ts` |

## Gaps (ordered as they'll be built)

### 1. Preview interaction
- **No hover outline or label.** The section name appears only after a click.
- **No inline "add section"** between sections in the preview.
- **Every edit reloads the full page.** Every save posts `reload` and the iframe runs `location.reload()`. Shopify re-renders only the changed section. The result is flicker and a 300–1500 ms wait per keystroke batch.
- No `shopify:section:load`-style event, so theme JS (sliders etc.) can't re-initialise after a swap.

### 2. History
- **No undo/redo** in the editor, so there's no Ctrl+Z.
- **No version history.** Publish overwrites `published`, so an older published version can't be restored.
- Publish and discard already exist (keep).

### 3. Templates
- **No alternate templates** (`product.offer`, `page.contact`…) and no per-item assignment.
- Product, collection (except storeplate) and page templates are **fixed Liquid**. Only `index.liquid` (and storeplate's `collection.liquid`) render `{% sections %}`, so those pages can't be designed with sections.
- `TEMPLATES` has no `cart` or `blog`. Landing pages (`modules/landing`) have their **own separate editor**.

### 4. Dynamic sources
- **No binding** of a setting to product, collection or shop fields or metafields. Settings hold only literal values.

### 5. Section library and styles
- Section types are **theme-specific**: there's no shared library of hero, banner, product grid, testimonial, FAQ, countdown, video, image-with-text, rich text, newsletter, trust badges or custom HTML.
- **No saved (reusable) sections.**
- Header/footer groups exist but are fixed by the theme.
- Theme-wide styles exist per theme (colors/fonts via `settings`) but don't follow a common shape. `checkout` branding mapping gives a usable common subset (accent, background, text, heading/body font).

### 6. Mobile-first
- **No per-device visibility** on sections.
- **No tablet preview width.**
- The editor's 3-pane layout switches to tabs only below `md` (768 px), so a 1024 px tablet gets a 256 + 320 px sidebar squeeze.

### 7. Custom design and AI
- **No free-form layout section** (columns, grid, spacing).
- **No AI section generation.** The AI gateway (`modules/ai` `generations.run`, per-plan daily cap via `ai.meter`) has product, collection and page capabilities only.

## Plan per gap (what this branch builds)

1. Extend the preview protocol: `hover` overlay with section names sent by the editor, a "+" add-between button that posts `add{sectionId, position}`, and a **section morph reload**. The storefront fetches the draft page, swaps only changed `[data-section-id]` nodes when the section set and order are unchanged, and otherwise falls back to a full reload with scroll kept. It also dispatches `shopnex:section:load` / `:unload`. Pages stay server-rendered: the morph reuses server HTML.
2. A pure history module (undo/redo, coalescing of rapid edits) with Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y. A `shop_theme_versions` table filled on publish (last 30 kept) with `versions` / `restoreVersion` routes; restoring writes the draft, never the live copy.
3. Alternate templates are document pages named `<base>-<name>` (e.g. `product-offer`), declared in the document's `templates` map. Per-item assignment lives in a theme-module table (`shop_template_assignments`). The storefront picks the assigned page. Product, collection, page, cart and blog templates render their page's sections around the template's own main content (`main` placeholder), so every page type is editable.
4. A dynamic source value is the string `{{ product.title }}` (product, collection, shop or page paths, metafields included). It's parsed and checked by pure helpers in storefront-sdk and resolved at render time against the real Liquid context, so the preview shows live data. The editor gets a "Connect dynamic source" picker.
5. A shared section library in the storefront core, available to every theme, styled with CSS variables mapped from each theme's checkout branding. Saved sections are a table and routes, with **Library** and **Saved** tabs in the add menu.
6. An optional `visibility` (`all|desktop|mobile`) on any section, rendered as a class plus CSS. Tablet preview at 820 px. The 3-pane layout starts at `lg` and tabs are used below it.
7. A `custom-layout` library section with column blocks (columns per device, gap, padding, width, colors, alignment). AI "Generate section" runs through a new additive capability `theme.section` on `generations.run` (so the per-plan quota applies). Its output is validated against the section schema by a pure `validateGeneratedSection` before it's added to the draft, and shown in the draft preview (the sandbox: nothing reaches live until publish).

Out of scope here (owned by other threads): checkout, cart logic, pricing, catalog, marketing, couriers and payments.
