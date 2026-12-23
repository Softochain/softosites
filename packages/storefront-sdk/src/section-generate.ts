// "Generate section from a prompt": what the theme editor offers the AI (the library's section types, described by
// their settings) and the check on what comes back. The answer only ever fills settings of a known section, never code:
// a value that isn't one the setting allows is left at its default, images and collections stay the merchant's to pick,
// links stay on the shop. The result goes into the theme's draft, so buyers see nothing until it is published.
import { LIBRARY_SECTION_PREFIX, isLibrarySection } from './section-library'
import {
  MAX_SECTION_BLOCKS,
  resolveBlocks,
  resolveSettings,
  type ThemeBlock,
  type ThemeDefinition,
  type ThemeSection,
  type ThemeSettingField,
  type ThemeSettings,
} from './theme'

/** Settings the AI may fill; the others (image, collection, code…) keep their defaults */
const GENERATABLE_TYPES = new Set(['text', 'textarea', 'url', 'color', 'range', 'select', 'checkbox'])
/** Never offered: what it renders is code, run as is */
const NOT_GENERATED = new Set([`${LIBRARY_SECTION_PREFIX}custom-html`])

export const MAX_GENERATED_TEXT = 2000

type SettingSummary = { id: string; label: string; type: string; options?: string[]; min?: number; max?: number }
export type GeneratableSection = {
  type: string
  name: string
  settings: SettingSummary[]
  blocks: { type: string; name: string; settings: SettingSummary[] }[]
  maxBlocks: number
}
/** What the AI answers (the theme.section capability's output) */
export type GeneratedSection = {
  type: string
  name: string
  settings: { id: string; value: string }[]
  blocks: { type: string; settings: { id: string; value: string }[] }[]
}

const summarize = (fields: readonly ThemeSettingField[]): SettingSummary[] =>
  fields
    .filter((f) => GENERATABLE_TYPES.has(f.type))
    .map((f) => ({
      id: f.id,
      label: f.label,
      type: f.type,
      ...(f.type === 'select' && { options: f.options.map((o) => o.value) }),
      ...(f.type === 'range' && { min: f.min, max: f.max }),
    }))

/** The section types the AI may choose from: the library's, as this theme has them */
export function generatableSections(definition: Pick<ThemeDefinition, 'sections'>): GeneratableSection[] {
  return Object.entries(definition.sections)
    .filter(([type]) => isLibrarySection(type) && !NOT_GENERATED.has(type))
    .map(([type, def]) => ({
      type,
      name: def.name,
      settings: summarize(def.settings),
      blocks: Object.entries(def.blocks).map(([blockType, b]) => ({
        type: blockType,
        name: b.name,
        settings: summarize(b.settings),
      })),
      maxBlocks: def.max_blocks ?? MAX_SECTION_BLOCKS,
    }))
}

/** A link on the shop itself: a path or an anchor, never another site or a script */
const SHOP_LINK = /^(\/(?!\/)[^\s"'<>\\]*|#[A-Za-z0-9_-]*)$/

/** The answer's value for one setting, if it is one the setting allows (else undefined: the default stays) */
function coerce(field: ThemeSettingField, raw: string): ThemeSettings[string] | undefined {
  const value = raw.trim()
  switch (field.type) {
    case 'text':
    case 'textarea':
      return value.slice(0, MAX_GENERATED_TEXT)
    case 'url':
      return SHOP_LINK.test(value) && value.length <= 500 ? value : undefined
    case 'color':
      return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : undefined
    case 'range': {
      const n = Number(value)
      if (!Number.isFinite(n) || n < field.min || n > field.max) return undefined
      const step = field.step ?? 1
      return Math.min(field.max, field.min + Math.round((n - field.min) / step) * step)
    }
    case 'select':
      return field.options.some((o) => o.value === value) ? value : undefined
    case 'checkbox':
      return value === 'true' ? true : value === 'false' ? false : undefined
    default:
      return undefined
  }
}

function settingsFrom(fields: readonly ThemeSettingField[], values: GeneratedSection['settings']): ThemeSettings {
  const answered: ThemeSettings = {}
  for (const { id, value } of values) {
    const field = fields.find((f) => f.id === id)
    if (!field || !GENERATABLE_TYPES.has(field.type)) continue
    const v = coerce(field, value)
    if (v !== undefined) answered[id] = v
  }
  return resolveSettings(fields, answered)
}

export type GeneratedSectionResult = { ok: true; section: ThemeSection; name: string } | { ok: false; error: string }

/**
 * The AI's answer as a section of this theme, checked against the section's schema; ids come from `newId`. Refused
 * when it names a section that can't be generated; anything else it got wrong falls back to the defaults.
 */
export function validateGeneratedSection(
  definition: Pick<ThemeDefinition, 'sections'>,
  generated: GeneratedSection,
  newId: (kind: 'section' | 'block') => string,
): GeneratedSectionResult {
  const def = definition.sections[generated.type]
  if (!def || !isLibrarySection(generated.type) || NOT_GENERATED.has(generated.type)) {
    return { ok: false, error: `The AI picked a section this editor can't add (${generated.type.slice(0, 64)})` }
  }
  const blocks: ThemeBlock[] = generated.blocks.flatMap((b) => {
    const blockDef = def.blocks[b.type]
    return blockDef ? [{ id: newId('block'), type: b.type, settings: settingsFrom(blockDef.settings, b.settings) }] : []
  })
  const section: ThemeSection = {
    id: newId('section'),
    type: generated.type,
    settings: settingsFrom(def.settings, generated.settings),
    // Past the section's limits (max_blocks, a type's limit) the rest goes
    ...(Object.keys(def.blocks).length > 0 && { blocks: resolveBlocks(def, blocks) }),
  }
  const name = generated.name.trim().slice(0, 100) || def.name
  return { ok: true, section, name }
}
