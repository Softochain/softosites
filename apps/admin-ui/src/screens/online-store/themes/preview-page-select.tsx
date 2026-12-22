import type { ThemeDefinition, ThemeDocument } from '@shopnex/storefront-sdk/theme'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { previewPageOptions, type PreviewCatalog } from './preview-pages'

type Props = {
  definition: ThemeDefinition | null
  catalog: PreviewCatalog
  /** Lists its alternate templates too (the theme editor) */
  document?: Pick<ThemeDocument, 'pages'> | null
  value: string
  onChange: (value: string) => void
  className?: string
}

export function PreviewPageSelect({ definition, catalog, document, value, onChange, className }: Props) {
  const options = previewPageOptions(definition, catalog, document)
  return (
    <Select items={options} value={value} onValueChange={(next) => next != null && onChange(String(next))}>
      <SelectTrigger className={className} aria-label="Preview page">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
