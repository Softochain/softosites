// Theme editor format, shared by the ShopNex admin (the editor) and themes (storefront templates).
//
//   - A theme describes what can be customized in a ThemeDefinition: global settings, section types with
//     their settings, each page's default sections, and optional styles (presets). The storefront serves
//     its themes at THEME_DEFINITION_PATH (e.g. https://shop.acme.com/shopnex/theme.json): a ThemeManifest
//     listing them, or a single ThemeDefinition for a storefront with one theme.
//   - The merchant's choices are a ThemeDocument. ShopNex stores it (a draft and a published copy);
//     the storefront reads it back with `storefront.theme.current` (or `theme.get` for a single theme) and
//     renders the sections in order.
//
// Themes must cope with anything in a document: unknown section types are skipped, and settings
// go through `resolveSettings`, which falls back to the field's default for missing or invalid values.
// The editor's live preview is in ./theme-preview (also exported here).
import { z } from 'zod'

/** Where a theme serves its ThemeDefinition, relative to the storefront origin */
export const THEME_DEFINITION_PATH = '/shopnex/theme.json'
export * from './theme-preview'

const Id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _')
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'A hex color like #8a3b32')

// ── definition (written by theme authors) ─────────────────────────────────────

const field = {
  id: Id,
  label: z.string().min(1).max(100),
  info: z.string().max(500).optional(),
  /** The editor shows neighbouring fields with the same group under one heading, e.g. "Social links" */
  group: z.string().min(1).max(60).optional(),
  /** The editor shows this field only while the setting with this id (in the same list) has a value: a logo's width once there is a logo */
  show_if: Id.optional(),
}

export const ThemeSettingField = z.discriminatedUnion('type', [
  z.object({ ...field, type: z.literal('text'), default: z.string().optional(), placeholder: z.string().optional() }),
  z.object({ ...field, type: z.literal('textarea'), default: z.string().optional() }),
  z.object({ ...field, type: z.literal('url'), default: z.string().optional() }),
  /** An image URL */
  z.object({ ...field, type: z.literal('image'), default: z.string().optional() }),
  z.object({ ...field, type: z.literal('color'), default: HexColor.optional() }),
  z.object({ ...field, type: z.literal('checkbox'), default: z.boolean().optional() }),
  z.object({
    ...field,
    type: z.literal('range'),
    min: z.number(),
    max: z.number(),
    step: z.number().positive().default(1),
    unit: z.string().max(10).optional(),
    default: z.number().optional(),
  }),
  z.object({
    ...field,
    type: z.literal('select'),
    options: z.array(z.object({ value: z.string(), label: z.string() })).min(1),
    default: z.string().optional(),
  }),
  /** A collection handle, picked from the shop's collections */
  z.object({ ...field, type: z.literal('collection'), default: z.string().optional() }),
  /**
   * Raw HTML or CSS the theme outputs as is (custom code sections, extra <head> tags, custom CSS).
   * Whoever edits it can run scripts on the storefront: themes should only offer it where that's intended.
   */
  z.object({ ...field, type: z.literal('code'), language: z.enum(['html', 'css']), default: z.string().optional() }),
])

/** A kind of block: a repeatable item inside a section (a slide, an announcement, a link), as in Shopify */
export const ThemeBlockDefinition = z.object({
  name: z.string().min(1).max(100),
  settings: z.array(ThemeSettingField).default([]),
  /** How many blocks of this type one section can hold */
  limit: z.number().int().min(1).optional(),
})

/**
 * The page whose sections are the theme's global ones (`{% section 'announcement-bar' %}`): the same on every page. The
 * theme editor lists them as a group at the top of each page's sections, not as a page of their own.
 */
export const THEME_STATIC_PAGE = 'static'

/** The most blocks one section holds, whatever its definition says */
export const MAX_SECTION_BLOCKS = 50

export const ThemeSectionDefinition = z.object({
  name: z.string().min(1).max(100),
  settings: z.array(ThemeSettingField).default([]),
  /** How many times the section can appear on one page */
  limit: z.number().int().min(1).optional(),
  /** For a global section (on the page `static`): which group of the editor's list it is in; default `header` */
  group: z.enum(['header', 'footer']).optional(),
  /** The block types the merchant can add to this section; none: the section has no blocks */
  blocks: z.record(Id, ThemeBlockDefinition).default({}),
  /** How many blocks (of any type) the section can hold; Shopify's `max_blocks` */
  max_blocks: z.number().int().min(1).max(MAX_SECTION_BLOCKS).optional(),
  /** Where the add-section picker files it (Text, Media, Products…) */
  category: z.string().min(1).max(40).optional(),
})

// ── document (the merchant's choices, stored by ShopNex) ──────────────────────

export const ThemeSettingValue = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()])
export const ThemeSettings = z.record(Id, ThemeSettingValue)

export const ThemeBlock = z.object({
  /** Stable within the section (the editor generates it) */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** A key of the section definition's `blocks` */
  type: Id,
  /** Hidden on the storefront but kept with its settings */
  disabled: z.boolean().optional(),
  settings: ThemeSettings,
})

export const ThemeSection = z.object({
  /** Stable within the page (the editor generates it); lets the preview scroll to the section */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** A key of the definition's `sections` */
  type: Id,
  /** Hidden on the storefront but kept with its settings */
  disabled: z.boolean().optional(),
  /**
   * On the global page only: a section the merchant added to the header or footer group (`globalGroupSections`). The
   * theme's own global sections have none: their definition's `group` says where they are.
   */
  group: z.enum(['header', 'footer']).optional(),
  /** Shown only on desktop or only on mobile (SECTION_VISIBILITY_BREAKPOINT). Absent: on every device. */
  visibility: z.enum(['desktop', 'mobile']).optional(),
  settings: ThemeSettings,
  /** In the merchant's order. Absent: none (a section whose definition has no block types). */
  blocks: z.array(ThemeBlock).max(MAX_SECTION_BLOCKS).optional(),
})

export const ThemePage = z.object({ sections: z.array(ThemeSection).max(50) })

export const ThemeDocument = z.object({
  /** The style (a key of the definition's `presets`) the merchant last applied; absent: the theme's defaults */
  preset: Id.optional(),
  settings: ThemeSettings,
  /** Keyed by page id, e.g. "home" */
  pages: z.record(Id, ThemePage).refine((pages) => Object.keys(pages).length <= 50, 'Too many pages'),
})

/**
 * A style: ready-made theme settings (colors, fonts…), and optionally pages. Applying one changes only the settings the
 * theme's styles set; the merchant's others (logo, announcement, social links, custom code…) are kept, and so are
 * their sections on pages the preset doesn't define (see `applyPreset`).
 */
export const ThemePreset = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(200).optional(),
  /** Theme setting values; fields left out take their default */
  settings: ThemeSettings.default({}),
  /** Replaces these pages' sections when the style is applied */
  pages: z.record(Id, ThemePage).optional(),
})

/**
 * Which of the theme's settings brand the hosted checkout (it isn't rendered by the theme): each names a
 * setting id. Colors take `color` settings, fonts `select` ones (the option value is a Google Fonts family,
 * or "System"/"system"), `logo` an `image` one. Left out, checkout keeps ShopNex's own look for that part.
 */
export const ThemeCheckoutBranding = z.object({
  background: Id.optional(),
  text: Id.optional(),
  /** Buttons and links */
  accent: Id.optional(),
  headingFont: Id.optional(),
  bodyFont: Id.optional(),
  logo: Id.optional(),
})

export const ThemeDefinition = z.object({
  /** Documents are stored per theme id: keep it stable across versions */
  id: Id,
  name: z.string().min(1).max(100),
  version: z.string().max(50).optional(),
  /** A picture of the theme for the admin's theme list: a path on the storefront (a theme's assets/screenshot.jpg is picked up on its own) */
  screenshot: z
    .string()
    .regex(/^\/[^?#]*$/, 'A path like /shopnex/assets/acme/screenshot.jpg')
    .optional(),
  settings: z.array(ThemeSettingField).default([]),
  sections: z.record(Id, ThemeSectionDefinition),
  pages: z.record(
    Id,
    z.object({
      name: z.string().min(1).max(100),
      /** Where the editor's preview shows this page (e.g. "/collections/all"); "/" for "home" when left out */
      path: z
        .string()
        .regex(/^\/[^?#]*$/, 'A path like /collections/all')
        .optional(),
      sections: z.array(ThemeSection),
    }),
  ),
  /**
   * Settings, sections and blocks the theme dropped on purpose, as paths (`sections/hero/settings/old_id`; a path covers
   * what is under it). A removal that is not listed here is a break for saved themes (`unaccountedRemovals`): the pull
   * request check (`theme-compat`) fails it unless it carries the `breaking-theme-change` label and a SQL migration that
   * moves what merchants saved, so a change that would orphan their content can't go unnoticed.
   */
  removed: z.array(z.string().max(200)).default([]),
  /** Styles the merchant can start from, in display order. The theme's own defaults are always offered too. */
  presets: z.record(Id, ThemePreset).default({}),
  /** How the hosted checkout picks up the theme's look; without it checkout isn't themed */
  checkout: ThemeCheckoutBranding.optional(),
})

/** What a storefront with several themes serves at THEME_DEFINITION_PATH. The first one is its default. */
export const ThemeManifest = z.object({
  themes: z
    .array(ThemeDefinition)
    .min(1)
    .refine((themes) => new Set(themes.map((t) => t.id)).size === themes.length, 'Theme ids must be unique'),
})

/** The storefront's themes from what it serves at THEME_DEFINITION_PATH (a manifest or a single definition) */
export function parseThemeManifest(json: unknown) {
  const single = ThemeDefinition.safeParse(json)
  if (single.success) return { success: true as const, themes: [single.data] }
  const manifest = ThemeManifest.safeParse(json)
  if (manifest.success) return { success: true as const, themes: manifest.data.themes }
  return { success: false as const, error: manifest.error }
}

// ── code (Online store → Themes → Edit code) ──────────────────────────────────
// A Liquid theme's templates can be edited from the admin. ShopNex stores the edited files per copy and
// storefronts render them instead of their own (`storefront.theme.files`). To show the originals, the
// admin reads them from the storefront: THEME_SOURCE_PATH with a preview token for a copy of that theme.

/** Where a Liquid storefront serves a theme's original files ({id}: the theme id), as a ThemeSource */
export const THEME_SOURCE_PATH = '/shopnex/themes/{id}/source.json'
export const themeSourcePath = (themeId: string) => THEME_SOURCE_PATH.replace('{id}', encodeURIComponent(themeId))

/** The folders a merchant can edit; files are `{folder}/{name}.liquid` */
export const THEME_CODE_FOLDERS = ['layout', 'templates', 'sections', 'snippets'] as const
export const ThemeFilePath = z
  .string()
  .regex(/^(layout|templates|sections|snippets)\/[a-z0-9][a-z0-9_-]{0,63}\.liquid$/, 'Like snippets/my-snippet.liquid')
/** Large enough for any template; a theme with more is doing something else */
export const MAX_THEME_FILE_BYTES = 256 * 1024
export const MAX_THEME_FILES = 200

/** A theme's own Liquid files by path */
export const ThemeSource = z.object({ files: z.record(ThemeFilePath, z.string()) })

export type ThemeSettingField = z.infer<typeof ThemeSettingField>
export type ThemeSettingFieldInput = z.input<typeof ThemeSettingField>
export type ThemeBlockDefinition = z.infer<typeof ThemeBlockDefinition>
export type ThemeSectionDefinition = z.infer<typeof ThemeSectionDefinition>
export type ThemePreset = z.infer<typeof ThemePreset>
export type ThemeCheckoutBranding = z.infer<typeof ThemeCheckoutBranding>
export type ThemeDefinition = z.infer<typeof ThemeDefinition>
/** What theme authors write (defaults not yet applied) */
export type ThemeDefinitionInput = z.input<typeof ThemeDefinition>
export type ThemeManifest = z.infer<typeof ThemeManifest>
export type ThemeSource = z.infer<typeof ThemeSource>
export type ThemeSettingValue = z.infer<typeof ThemeSettingValue>
export type ThemeSettings = z.infer<typeof ThemeSettings>
export type ThemeSection = z.infer<typeof ThemeSection>
export type ThemeBlock = z.infer<typeof ThemeBlock>
export type ThemePage = z.infer<typeof ThemePage>
export type ThemeDocument = z.infer<typeof ThemeDocument>

// ── helpers for themes and the editor ─────────────────────────────────────────

function valid(f: ThemeSettingField, v: unknown): boolean {
  switch (f.type) {
    case 'checkbox':
      return typeof v === 'boolean'
    case 'range':
      return typeof v === 'number' && v >= f.min && v <= f.max
    case 'select':
      return f.options.some((o) => o.value === v)
    case 'color':
      return typeof v === 'string' && HexColor.safeParse(v).success
    default:
      return typeof v === 'string'
  }
}

const fallback = (f: ThemeSettingField): ThemeSettingValue =>
  f.default ??
  (f.type === 'checkbox' ? false : f.type === 'range' ? f.min : f.type === 'select' ? f.options[0]!.value : '')

/** Whether the editor shows a field: it has no `show_if`, or the setting it names is set (not empty, not off) */
export function isSettingShown(field: ThemeSettingField, values: ThemeSettings): boolean {
  if (!field.show_if) return true
  const value = values[field.show_if]
  return value !== undefined && value !== null && value !== '' && value !== false
}

/** Every field's value: the stored one when valid for the field, else its default. Unknown keys are dropped. */
export function resolveSettings(fields: readonly ThemeSettingField[], values: ThemeSettings = {}): ThemeSettings {
  return Object.fromEntries(fields.map((f) => [f.id, valid(f, values[f.id]) ? values[f.id]! : fallback(f)]))
}

/**
 * A section's blocks as a theme should render them: in order, each with every setting resolved. Blocks of a type
 * the section no longer has are skipped, as are those past the section's `max_blocks` or a type's `limit`, so a
 * document written for an older or different theme version still renders. Hidden blocks are kept (`disabled`):
 * the editor lists them, the storefront leaves them out.
 */
export function resolveBlocks(section: ThemeSectionDefinition, blocks: readonly ThemeBlock[] = []): ThemeBlock[] {
  const perType = new Map<string, number>()
  const resolved: ThemeBlock[] = []
  for (const block of blocks) {
    const type = section.blocks[block.type]
    if (!type || resolved.length >= (section.max_blocks ?? MAX_SECTION_BLOCKS)) continue
    const count = (perType.get(block.type) ?? 0) + 1
    if (type.limit !== undefined && count > type.limit) continue
    perType.set(block.type, count)
    resolved.push({ ...block, settings: resolveSettings(type.settings, block.settings) })
  }
  return resolved
}

/**
 * The theme's global sections ({% section %}: the announcement bar, the footer…) as a document should hold them. The
 * theme owns which exist, so the merchant's saved list is kept as it is (order, settings, blocks, hidden), and every
 * section the theme's static page lists that it lacks is added with the theme's defaults, right after the nearest
 * section before it in the theme's list. A document saved before the theme had a global section (a footer that became
 * editable later) has none of it, and the editor and the storefront must agree that it is there.
 *
 * A section the merchant has counts as the theme's by id, else by type (as `{% section 'footer' %}` finds it), so a
 * second one the merchant added never makes a duplicate. Nothing the merchant saved is changed or dropped, and
 * resolving the result again changes nothing. `stored` undefined: the merchant never saved any, so the theme's own.
 */
export function resolveGlobalSections(definition: ThemeDefinition, stored?: readonly ThemeSection[]): ThemeSection[] {
  const themeSections = definition.pages[THEME_STATIC_PAGE]?.sections ?? []
  const result = [...(stored ?? themeSections)]
  if (!stored) return result
  let insertAt = 0
  for (const base of themeSections) {
    const has = result.findIndex((s) => s.id === base.id)
    const found = has !== -1 ? has : result.findIndex((s) => s.type === base.type)
    if (found !== -1) {
      insertAt = found + 1
      continue
    }
    result.splice(insertAt, 0, base)
    insertAt++
  }
  return result
}

export type ThemeSectionGroup = 'header' | 'footer'

/** Narrower than this (px) is mobile for a section's `visibility`, as in Shopify's themes */
export const SECTION_VISIBILITY_BREAKPOINT = 750

/** The class a section's wrapper gets for its `visibility`, and the rules that hide it (written once a page) */
export function sectionVisibilityClass(visibility: ThemeSection['visibility']): string | null {
  return visibility === 'desktop' ? 'shopnex-hide-mobile' : visibility === 'mobile' ? 'shopnex-hide-desktop' : null
}
export const SECTION_VISIBILITY_CSS =
  `@media (max-width:${String(SECTION_VISIBILITY_BREAKPOINT - 1)}px){.shopnex-hide-mobile{display:none!important}}` +
  `@media (min-width:${String(SECTION_VISIBILITY_BREAKPOINT)}px){.shopnex-hide-desktop{display:none!important}}`

/** Whether a section on the global page is one of the theme's own (`{% section %}` in its layout) */
export function isThemeGlobalSection(definition: ThemeDefinition, section: ThemeSection): boolean {
  if (section.group) return false
  return (
    !!definition.sections[section.type]?.group ||
    !!definition.pages[THEME_STATIC_PAGE]?.sections.some((s) => s.type === section.type)
  )
}

/** Which group a section of the global page is listed (and rendered) in */
export function globalSectionGroup(definition: ThemeDefinition, section: ThemeSection): ThemeSectionGroup {
  return (section.group ?? definition.sections[section.type]?.group) === 'footer' ? 'footer' : 'header'
}

/**
 * Header and footer groups, as in Shopify: the sections the merchant added to a group render next to the theme's own
 * global section in that group. Each one goes after the theme section above it in the group's order, or before the
 * group's first theme section when nothing of the theme's is above it. A group without any theme section renders
 * nothing extra (its layout has nowhere to put them).
 */
export function globalGroupSections(
  definition: ThemeDefinition,
  global: readonly ThemeSection[],
  anchor: ThemeSection,
): { before: ThemeSection[]; after: ThemeSection[] } {
  const group = globalSectionGroup(definition, anchor)
  const members = global.filter((s) => globalSectionGroup(definition, s) === group)
  const index = members.findIndex((s) => s.id === anchor.id)
  const result = { before: [] as ThemeSection[], after: [] as ThemeSection[] }
  if (index === -1) return result
  for (let i = index + 1; i < members.length && !isThemeGlobalSection(definition, members[i]!); i++) {
    result.after.push(members[i]!)
  }
  const firstTheme = members.findIndex((s) => isThemeGlobalSection(definition, s))
  if (firstTheme === index) result.before = members.slice(0, index)
  return result
}

/**
 * A stored document as the theme means it today: what the theme owns (its global sections) is always complete
 * (`resolveGlobalSections`). Used by whatever reads a document, so the storefront and the editor see the same
 * sections. It keeps everything else the merchant saved; settings and a page the merchant never edited are filled from
 * the theme's defaults where they are read (`resolveSettings`, the page's default sections). Resolving again changes
 * nothing.
 *
 * A change to what a document holds (a setting renamed, settings moved into blocks) is not done here but by a SQL
 * migration in modules/db/migrations, once, for every saved theme: the pull request check refuses the change without it.
 */
export function resolveDocument(definition: ThemeDefinition, document: ThemeDocument): ThemeDocument {
  if (!(THEME_STATIC_PAGE in definition.pages)) return document
  return {
    ...document,
    pages: {
      ...document.pages,
      [THEME_STATIC_PAGE]: {
        sections: resolveGlobalSections(definition, document.pages[THEME_STATIC_PAGE]?.sections),
      },
    },
  }
}

/**
 * Everything a theme declares that a saved document can hold something under, as sorted paths: `settings/<id>`,
 * `sections/<type>`, `sections/<type>/settings/<id>`, `sections/<type>/blocks/<block>` and
 * `sections/<type>/blocks/<block>/settings/<id>`. A theme's structure check keeps the last recorded list.
 */
export function themeStructure(definition: ThemeDefinition): string[] {
  const paths = definition.settings.map((f) => `settings/${f.id}`)
  for (const [type, section] of Object.entries(definition.sections)) {
    paths.push(`sections/${type}`, ...section.settings.map((f) => `sections/${type}/settings/${f.id}`))
    for (const [name, block] of Object.entries(section.blocks)) {
      paths.push(
        `sections/${type}/blocks/${name}`,
        ...block.settings.map((f) => `sections/${type}/blocks/${name}/settings/${f.id}`),
      )
    }
  }
  return paths.sort()
}

/**
 * What a theme used to declare (`previous`, from `themeStructure`) and no longer does, unless the theme lists it (or a
 * path above it) in `removed`: a merchant may have content saved there, which would silently stop showing. Additions are
 * always fine. The pull request check (`theme-compat`) fails what this returns, unless it comes with a SQL migration.
 */
export function unaccountedRemovals(previous: readonly string[], definition: ThemeDefinition): string[] {
  const now = new Set(themeStructure(definition))
  const listed = (path: string) => definition.removed.some((r) => path === r || path.startsWith(`${r}/`))
  return previous.filter((path) => !now.has(path) && !listed(path)).sort()
}

/** The document a shop starts from: default settings and each page's default sections */
export function defaultDocument(definition: ThemeDefinition): ThemeDocument {
  return {
    settings: resolveSettings(definition.settings),
    pages: Object.fromEntries(Object.entries(definition.pages).map(([id, page]) => [id, { sections: page.sections }])),
  }
}

/**
 * The document with a style applied (a key of `presets`, or null for the theme's own look). Only the settings that
 * styles set (any style's `settings`, e.g. colors and fonts) change: they come from the style, or are the theme's defaults
 * where this style leaves one out, so nothing of the previous style stays behind. Every other setting, the merchant's
 * logo, announcement, links and custom code, is kept. Pages the style defines get its sections; the others keep the
 * merchant's.
 */
export function applyPreset(
  definition: ThemeDefinition,
  document: ThemeDocument,
  presetId: string | null,
): ThemeDocument {
  const preset = presetId === null ? undefined : definition.presets[presetId]
  if (presetId !== null && !preset) throw new Error(`Unknown preset: ${presetId}`)
  const styled = new Set(Object.values(definition.presets).flatMap((p) => Object.keys(p.settings)))
  const kept = Object.fromEntries(Object.entries(document.settings).filter(([id]) => !styled.has(id)))
  const { preset: _, ...rest } = document
  return {
    ...rest,
    ...(presetId === null ? {} : { preset: presetId }),
    settings: resolveSettings(definition.settings, { ...preset?.settings, ...kept }),
    pages: { ...document.pages, ...preset?.pages },
  }
}

/**
 * A document from someone else (a marketplace theme style) made safe to add: only settings the definition
 * knows, minus `code` ones (custom CSS/HTML runs on the storefront), and only sections it knows, except
 * code-only ones (a Custom HTML section would show its placeholder). What's left still goes through
 * `resolveSettings` when rendered.
 */
export function withoutCodeSettings(definition: ThemeDefinition, document: ThemeDocument): ThemeDocument {
  const keep = (fields: readonly ThemeSettingField[], values: ThemeSettings) =>
    Object.fromEntries(
      fields.filter((f) => f.type !== 'code' && f.id in values).map((f) => [f.id, values[f.id]!] as const),
    )
  const preset = document.preset && document.preset in definition.presets ? document.preset : undefined
  return {
    ...(preset && { preset }),
    settings: keep(definition.settings, document.settings),
    pages: Object.fromEntries(
      Object.entries(document.pages).map(([id, page]) => [
        id,
        {
          sections: page.sections.flatMap((s) => {
            const section = definition.sections[s.type]
            const codeOnly = section?.settings.length && section.settings.every((f) => f.type === 'code')
            if (!section || codeOnly) return []
            const { blocks, ...rest } = s
            const kept = blocks?.flatMap((b) => {
              const type = section.blocks[b.type]
              return type ? [{ ...b, settings: keep(type.settings, b.settings) }] : []
            })
            return [{ ...rest, settings: keep(section.settings, s.settings), ...(kept && { blocks: kept }) }]
          }),
        },
      ]),
    ),
  }
}

// ── templates (alternate layouts per item, Shopify's `product.offer`) ─────────

/** The page types that can have alternate templates, assigned per product, collection or page */
export const THEME_TEMPLATE_BASES = ['product', 'collection', 'page'] as const
export type ThemeTemplateBase = (typeof THEME_TEMPLATE_BASES)[number]

/**
 * The reserved section type that stands for a template's own content (the product form, the collection grid, the page
 * body) on a template page the merchant arranges: sections go above and below it. Never removable, at most one.
 */
export const THEME_MAIN_SECTION = 'main'

/** In the editor's preview only: show this template page (e.g. `product-offer`) instead of the item's assigned one */
export const THEME_TEMPLATE_PARAM = 'shopnex_template'

/** The part after `product-` in an alternate template's page id: lowercase letters, digits, `_` and `-` */
export const ThemeTemplateSuffix = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/)

/** A template page id: the base (`product`) or an alternate (`product-offer`) */
export function templatePageId(base: ThemeTemplateBase, suffix?: string | null): string {
  return suffix ? `${base}-${suffix}` : base
}

/** `product-offer` → { base: 'product', suffix: 'offer' }; `product` → suffix null; anything else → null */
export function parseTemplatePageId(id: string): { base: ThemeTemplateBase; suffix: string | null } | null {
  for (const base of THEME_TEMPLATE_BASES) {
    if (id === base) return { base, suffix: null }
    if (id.startsWith(`${base}-`)) {
      const suffix = id.slice(base.length + 1)
      if (ThemeTemplateSuffix.safeParse(suffix).success) return { base, suffix }
    }
  }
  return null
}

/** The alternate template page ids a document has for a base, sorted (not the base itself) */
export function alternateTemplates(document: Pick<ThemeDocument, 'pages'>, base: ThemeTemplateBase): string[] {
  return Object.keys(document.pages)
    .filter((id) => parseTemplatePageId(id)?.base === base && id !== base)
    .sort()
}

/**
 * Which template page renders an item: its assigned one when the document still has it (a deleted template falls back),
 * else the base. `assigned` is the page id stored for the item, or null.
 */
export function activeTemplate(
  document: Pick<ThemeDocument, 'pages'>,
  base: ThemeTemplateBase,
  assigned: string | null | undefined,
): string {
  if (assigned && assigned !== base && parseTemplatePageId(assigned)?.base === base && assigned in document.pages) {
    return assigned
  }
  return base
}

/** A template page's starting sections: the theme's own for the base when it declares them, else just its content */
export function defaultTemplateSections(definition: ThemeDefinition, base: ThemeTemplateBase): ThemeSection[] {
  return definition.pages[base]?.sections ?? [{ id: THEME_MAIN_SECTION, type: THEME_MAIN_SECTION, settings: {} }]
}

// ── dynamic sources ───────────────────────────────────────────────────────────

/** Where a dynamic source reads from: the page's product, collection or page, or the shop */
export const DYNAMIC_SOURCE_ROOTS = ['product', 'collection', 'page', 'shop'] as const
export type DynamicSourceRoot = (typeof DYNAMIC_SOURCE_ROOTS)[number]

/** Setting field types a dynamic source can fill */
export const DYNAMIC_SOURCE_FIELD_TYPES = ['text', 'textarea', 'url', 'image'] as const
export type DynamicSourceFieldType = (typeof DYNAMIC_SOURCE_FIELD_TYPES)[number]

export interface DynamicSource {
  root: DynamicSourceRoot
  path: string[]
}

/** The prefix of a custom field (a metafield, in Shopify's words) path: `product.custom_fields.material` */
export const DYNAMIC_SOURCE_CUSTOM_FIELDS = 'custom_fields'

const dynamicSourcePattern = /^\{\{\s*([a-z]+)((?:\.[a-z0-9_]+){1,3})\s*\}\}$/

/**
 * A setting value connected to the page's data, as Shopify's "Connect dynamic source": exactly `{{ product.title }}`
 * (or `{{ product.custom_fields.material }}`), nothing around it, no filters. Anything else is a plain value.
 */
export function parseDynamicSource(value: unknown): DynamicSource | null {
  if (typeof value !== 'string' || value.length > 200) return null
  const match = dynamicSourcePattern.exec(value.trim())
  if (!match) return null
  const root = match[1] as DynamicSourceRoot
  if (!DYNAMIC_SOURCE_ROOTS.includes(root)) return null
  const path = match[2]!.slice(1).split('.')
  // A custom field needs its key, and nothing goes past it
  if (path[0] === DYNAMIC_SOURCE_CUSTOM_FIELDS && path.length !== 2) return null
  if (path[0] !== DYNAMIC_SOURCE_CUSTOM_FIELDS && path.length > 2) return null
  return { root, path }
}

export const isDynamicSource = (value: unknown) => parseDynamicSource(value) !== null

/** The value that connects a setting to a source: `{{ product.title }}` */
export function dynamicSourceValue(source: DynamicSource): string {
  return `{{ ${[source.root, ...source.path].join('.')} }}`
}

export interface DynamicSourceOption {
  /** `product.title` */
  key: string
  root: DynamicSourceRoot
  path: string[]
  label: string
  types: readonly DynamicSourceFieldType[]
}

const TEXT = ['text', 'textarea'] as const
const option = (key: string, label: string, types: readonly DynamicSourceFieldType[]): DynamicSourceOption => {
  const [root, ...path] = key.split('.') as [DynamicSourceRoot, ...string[]]
  return { key, root, path, label, types }
}

/** The fields the editor offers to connect, per source */
export const DYNAMIC_SOURCE_OPTIONS: readonly DynamicSourceOption[] = [
  option('product.title', 'Product title', TEXT),
  option('product.vendor', 'Product vendor', TEXT),
  option('product.type', 'Product type', TEXT),
  option('product.price', 'Product price', TEXT),
  option('product.compare_at_price', 'Product compare-at price', TEXT),
  option('product.description', 'Product description', ['textarea']),
  option('product.featured_image', 'Product image', ['image']),
  option('product.url', 'Product link', ['url']),
  option('collection.title', 'Collection title', TEXT),
  option('collection.description', 'Collection description', ['textarea']),
  option('collection.image', 'Collection image', ['image']),
  option('collection.url', 'Collection link', ['url']),
  option('page.title', 'Page title', TEXT),
  option('page.summary', 'Page summary', TEXT),
  option('page.url', 'Page link', ['url']),
  option('shop.name', 'Store name', TEXT),
]

/**
 * What a field on a page can connect to: the page's own item (a product page's product, a collection page's
 * collection, a page's page) and the shop, which every page has. `base` is the page's template base, or null.
 */
export function dynamicSourcesFor(fieldType: string, base: ThemeTemplateBase | null): DynamicSourceOption[] {
  return DYNAMIC_SOURCE_OPTIONS.filter(
    (o) => (o.types as readonly string[]).includes(fieldType) && (o.root === 'shop' || o.root === base),
  )
}

/** Whether a field on a page of this base can connect a custom field: products have them (`product.custom_fields.material`) */
export const canConnectCustomFields = (fieldType: string, base: ThemeTemplateBase | null) =>
  base === 'product' && (DYNAMIC_SOURCE_FIELD_TYPES as readonly string[]).includes(fieldType)

/** A readable name for a connected value: `Product title`, `Product · custom field material` */
export function dynamicSourceLabel(source: DynamicSource): string {
  const key = [source.root, ...source.path].join('.')
  const known = DYNAMIC_SOURCE_OPTIONS.find((o) => o.key === key)
  if (known) return known.label
  const root = source.root.charAt(0).toUpperCase() + source.root.slice(1)
  if (source.path[0] === DYNAMIC_SOURCE_CUSTOM_FIELDS) return `${root} · custom field ${source.path[1]}`
  return `${root} · ${source.path.join('.')}`
}
export * from './section-library'
export * from './section-generate'
