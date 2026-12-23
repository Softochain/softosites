// What the "Generate a section" dialog shows of the AI's answer before it is added: only the settings that are text a
// buyer reads (headings, paragraphs). Choices like alignment ("center") or width ("page"), colours, numbers, links and
// images are layout, not content, so they are left out.
import type { ThemeSectionDefinition } from '@shopnex/storefront-sdk/theme'
import type { z } from 'zod'

const CONTENT_TYPES = new Set(['text', 'textarea'])

export function previewTexts<S extends { id: string; value: string }>(
  def: Pick<z.output<typeof ThemeSectionDefinition>, 'settings'> | undefined,
  settings: S[],
  max = 4,
): S[] {
  if (!def) return []
  const content = new Set(def.settings.filter((f) => CONTENT_TYPES.has(f.type)).map((f) => f.id))
  return settings.filter((s) => content.has(s.id) && s.value.trim() !== '').slice(0, max)
}
