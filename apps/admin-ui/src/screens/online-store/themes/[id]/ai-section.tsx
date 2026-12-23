// ✨ Generate a section from a prompt. The AI only picks one of the library's sections and fills its settings (never
// code, images or links off the shop); the answer is checked against that section's schema here as well, then goes into
// the draft like any added section, so buyers see nothing until the theme is published. Uses the shop's AI quota.
// Hidden when no AI is set up (Settings → AI).
import { AI_TONES, aiCapabilities } from '@shopnex/marketplace-sdk/ai'
import {
  generatableSections,
  validateGeneratedSection,
  type ThemeDefinition,
  type ThemeSection,
} from '@shopnex/storefront-sdk'
import { useMemo } from 'react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { AiDialog, options } from '@/components/admin/ai-dialog'
import { SelectField, TextareaField, useZodForm } from '@/components/admin/form'

const promptInput = aiCapabilities['theme.section'].input.pick({ prompt: true, tone: true })

export function GenerateSection({
  definition,
  newId,
  onUse,
}: {
  definition: ThemeDefinition
  newId: (kind: 'section' | 'block') => string
  onUse: (section: ThemeSection) => void
}) {
  const sections = useMemo(() => generatableSections(definition), [definition])
  const form = useZodForm(promptInput, { defaultValues: { prompt: '', tone: 'neutral' } })
  if (sections.length === 0) return null
  return (
    <div className="flex items-center justify-between gap-2 border-t pt-3">
      <p className="text-xs text-muted-foreground">Describe a section and AI builds it from the library.</p>
      <AiDialog
        capability="theme.section"
        subject={{}}
        title="Generate a section"
        trigger="Generate with AI"
        description="Say what the section should show. AI picks a library section and fills in the text, colours and layout. Add images after. It goes into your draft; buyers see it once you publish."
        input={() =>
          new Promise((resolve) =>
            void form.handleSubmit(
              (values: z.output<typeof promptInput>) => resolve({ ...values, sections }),
              () => resolve(null),
            )(),
          )
        }
        fields={
          <>
            <TextareaField
              control={form.control}
              name="prompt"
              label="What should it show?"
              description="e.g. “Three columns about free delivery, cash on delivery and easy returns, on a dark background”"
              rows={4}
            />
            <SelectField control={form.control} name="tone" label="Tone" options={options(AI_TONES)} />
          </>
        }
        preview={(output) => {
          const def = definition.sections[output.type]
          const text = output.settings.filter((s) => s.value && !/^#|^\d+$/.test(s.value)).slice(0, 4)
          return (
            <>
              <p className="text-base font-semibold">{output.name}</p>
              <p className="text-xs text-muted-foreground">
                {def?.name ?? output.type}
                {output.blocks.length > 0 && ` · ${output.blocks.length} ${output.blocks.length === 1 ? 'block' : 'blocks'}`}
              </p>
              <ul className="space-y-1">
                {text.map((s) => (
                  <li key={s.id} className="line-clamp-2">
                    {s.value}
                  </li>
                ))}
              </ul>
            </>
          )
        }}
        onUse={(output) => {
          const result = validateGeneratedSection(definition, output, newId)
          if (!result.ok) {
            toast.error(result.error)
            return
          }
          onUse(result.section)
          toast.success(`Added “${result.name}” to the draft`)
        }}
      />
    </div>
  )
}
