// ✨ Generate a section from a prompt. The AI only picks one of the library's sections and fills its settings (never
// code, images or links off the shop); the answer is checked against that section's schema here as well, then goes into
// the draft like any added section, so buyers see nothing until the theme is published. Uses the shop's AI quota.
// Hidden when no AI is set up (Settings → AI). The "Add section" dialog only has the button (GenerateSectionButton): it
// closes itself and the editor opens this dialog, so the two never sit on top of each other.
import { AI_TONES, aiCapabilities } from '@shopnex/marketplace-sdk/ai'
import {
  generatableSections,
  validateGeneratedSection,
  type ThemeDefinition,
  type ThemeSection,
} from '@shopnex/storefront-sdk'
import { SparklesIcon } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { AiDialog, options, useAiProviders } from '@/components/admin/ai-dialog'
import { Button } from '@/components/ui/button'
import { SelectField, TextareaField, useZodForm } from '@/components/admin/form'
import { previewTexts } from '../ai-section-preview'

const promptInput = aiCapabilities['theme.section'].input.pick({ prompt: true, tone: true })

/** The "Generate with AI" row under the add-section list; hidden when there is no AI or nothing it can build */
export function GenerateSectionButton({ definition, onOpen }: { definition: ThemeDefinition; onOpen: () => void }) {
  const sections = useMemo(() => generatableSections(definition), [definition])
  const providers = useAiProviders('theme.section')
  if (sections.length === 0 || providers.length === 0) return null
  return (
    <div className="flex items-center justify-between gap-2 border-t pt-3">
      <p className="text-xs text-muted-foreground">Describe a section and AI builds it from the library.</p>
      <Button type="button" variant="ghost" size="sm" onClick={onOpen}>
        <SparklesIcon />
        Generate with AI
      </Button>
    </div>
  )
}

export function GenerateSection({
  definition,
  newId,
  onUse,
  open,
  onOpenChange,
}: {
  definition: ThemeDefinition
  newId: (kind: 'section' | 'block') => string
  onUse: (section: ThemeSection) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const sections = useMemo(() => generatableSections(definition), [definition])
  const form = useZodForm(promptInput, { defaultValues: { prompt: '', tone: 'neutral' } })
  if (sections.length === 0) return null
  return (
    <AiDialog
      capability="theme.section"
      subject={{}}
      title="Generate a section"
      trigger={null}
      open={open}
      onOpenChange={onOpenChange}
      description="Say what the section should show. AI picks a library section and fills in the text, colours and layout. Add images after. It goes into your draft; buyers see it once you publish."
      input={() =>
        new Promise(
          (resolve) =>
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
        const text = previewTexts(def, output.settings)
        return (
          <>
            <p className="text-base font-semibold">{output.name}</p>
            <p className="text-xs text-muted-foreground">
              {def?.name ?? output.type}
              {output.blocks.length > 0 &&
                ` · ${output.blocks.length} ${output.blocks.length === 1 ? 'block' : 'blocks'}`}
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
  )
}
