// One input per theme setting field type (ThemeSettingField in @shopnex/storefront-sdk/theme).
// Controlled: values live in the theme document, every change autosaves.
import { useQuery } from '@tanstack/react-query'
import { ChevronDownIcon } from 'lucide-react'
import { useId } from 'react'
import { isSettingShown, parseDynamicSource } from '@shopnex/storefront-sdk/theme'
import type {
  ThemeSettingField,
  ThemeSettingValue,
  ThemeSettings,
  ThemeTemplateBase,
} from '@shopnex/storefront-sdk/theme'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { orpc } from '@/lib/orpc'
import { ConnectedSource, DynamicSourceButton } from './dynamic-source-picker'
import { ImageSetting } from './image-setting'

// Select items can't be empty strings
const NONE = '__none'
// ThemeSettingValue's limit for strings
const MAX_CODE_LENGTH = 10_000

export function SettingFields({
  fields,
  values,
  onChange,
  sources,
}: {
  fields: readonly ThemeSettingField[]
  /** Resolved: every field has a value */
  values: ThemeSettings
  onChange: (id: string, value: ThemeSettingValue) => void
  /**
   * Section and block settings can connect to the page's data: the open page's template base (null on pages without
   * an item, where only the shop is offered). Leave out for theme-wide settings, which can't.
   */
  sources?: { base: ThemeTemplateBase | null }
}) {
  if (!fields.length) return <p className="text-sm text-muted-foreground">This section has no settings.</p>
  const runs: { group?: string; fields: ThemeSettingField[] }[] = []
  // A field with `show_if` waits for the setting it names to have a value
  for (const f of fields.filter((field) => isSettingShown(field, values))) {
    const last = runs.at(-1)
    if (last && last.group === f.group) last.fields.push(f)
    else runs.push({ group: f.group, fields: [f] })
  }
  return (
    <FieldGroup>
      {runs.map((run, index) => {
        const items = run.fields.map((f) => (
          <SettingField
            key={f.id}
            field={f}
            value={values[f.id] ?? null}
            onChange={(v) => onChange(f.id, v)}
            sources={sources}
          />
        ))
        // Fields with a group, next to each other, fold into a drop-down named after the group; the first starts open
        return run.group ? (
          <details key={run.fields[0]!.id} open={index === 0} className="group rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
              {run.group}
              <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="space-y-4 border-t p-3">{items}</div>
          </details>
        ) : (
          items
        )
      })}
    </FieldGroup>
  )
}

function SettingField({
  field: f,
  value,
  onChange,
  sources,
}: {
  field: ThemeSettingField
  value: ThemeSettingValue
  onChange: (value: ThemeSettingValue) => void
  sources?: { base: ThemeTemplateBase | null }
}) {
  const id = useId()
  const text = typeof value === 'string' ? value : ''
  const connectable = !!sources && (f.type === 'text' || f.type === 'textarea' || f.type === 'url' || f.type === 'image')

  if (connectable && parseDynamicSource(text)) {
    return (
      <Field>
        <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
        <ConnectedSource
          id={id}
          value={text}
          base={sources.base}
          onDisconnect={() => onChange(f.type === 'image' || f.type === 'url' ? '' : (f.default ?? ''))}
        />
        {f.info && <FieldDescription>{f.info}</FieldDescription>}
      </Field>
    )
  }

  if (f.type === 'checkbox') {
    return (
      <Field>
        <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
            className="size-4 accent-primary"
          />
          {f.label}
        </label>
        {f.info && <FieldDescription>{f.info}</FieldDescription>}
      </Field>
    )
  }

  let input: React.ReactNode
  switch (f.type) {
    case 'textarea':
      input = <Textarea id={id} value={text} rows={4} onChange={(e) => onChange(e.target.value)} />
      break
    case 'code':
      input = (
        <div className="space-y-1">
          <Textarea
            id={id}
            value={text}
            rows={8}
            maxLength={MAX_CODE_LENGTH}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={f.language === 'css' ? '.my-class { color: #803f3b; }' : '<div>…</div>'}
            onChange={(e) => onChange(e.target.value)}
            className="font-mono text-xs"
          />
          <p className="text-right text-xs text-muted-foreground tabular-nums">
            {text.length.toLocaleString()} / {MAX_CODE_LENGTH.toLocaleString()}
          </p>
        </div>
      )
      break
    case 'color':
      input = (
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={f.label}
            value={text || '#000000'}
            onChange={(e) => onChange(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded border bg-transparent p-0.5"
          />
          <Input id={id} value={text} onChange={(e) => onChange(e.target.value)} className="font-mono" maxLength={7} />
        </div>
      )
      break
    case 'range': {
      const n = typeof value === 'number' ? value : f.min
      input = (
        <div className="flex items-center gap-3">
          <input
            id={id}
            type="range"
            min={f.min}
            max={f.max}
            step={f.step}
            value={n}
            onChange={(e) => onChange(Number(e.target.value))}
            className="flex-1 accent-primary"
          />
          <span className="w-12 text-right text-sm tabular-nums">
            {n}
            {f.unit}
          </span>
        </div>
      )
      break
    }
    case 'select':
      input = <Choice id={id} value={text} options={f.options} onChange={onChange} />
      break
    case 'collection':
      input = <CollectionChoice id={id} value={text} onChange={onChange} />
      break
    case 'image':
      input = <ImageSetting id={id} value={text} onChange={onChange} />
      break
    default:
      input = (
        <Input
          id={id}
          value={text}
          placeholder={f.type === 'text' ? f.placeholder : f.type === 'url' ? '/collections/… or https://…' : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )
  }

  return (
    <Field>
      {connectable ? (
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
          <DynamicSourceButton fieldType={f.type} base={sources.base} onConnect={onChange} />
        </div>
      ) : (
        <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
      )}
      {input}
      {f.info && <FieldDescription>{f.info}</FieldDescription>}
    </Field>
  )
}

function Choice({
  id,
  value,
  options,
  onChange,
}: {
  id: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const items = options.map((o) => ({ ...o, value: o.value || NONE }))
  return (
    <Select items={items} value={value || NONE} onValueChange={(v) => onChange(v === NONE ? '' : String(v))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function CollectionChoice({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { data = [] } = useQuery(orpc.admin.collections.list.queryOptions({ input: { limit: 100, offset: 0 } }))
  const options = [{ value: '', label: 'None' }, ...data.map((c) => ({ value: c.slug, label: c.title }))]
  // A handle that no longer exists stays visible instead of silently reading "None"
  if (value && !data.some((c) => c.slug === value)) options.push({ value, label: `${value} (not found)` })
  return <Choice id={id} value={value} options={options} onChange={onChange} />
}
