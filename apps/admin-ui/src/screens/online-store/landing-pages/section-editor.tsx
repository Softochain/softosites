// The fields of one section, from its spec in section-fields. Changes go straight to the page being edited.
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import type { LandingSection } from '@shopnex/landing/contract'
import { ImagePickerDialog } from '@/components/admin/image-picker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SECTION_FIELDS, type FieldSpec, type ItemField } from './section-fields'

type Values = Record<string, unknown>

export function SectionEditor({
  section,
  onChange,
}: {
  section: LandingSection
  onChange: (next: LandingSection) => void
}) {
  const values = section as unknown as Values
  const set = (key: string, value: unknown) => onChange({ ...section, [key]: value } as LandingSection)
  return (
    <div className="space-y-4">
      {SECTION_FIELDS[section.type].map((spec) => (
        <FieldInput key={spec.key} spec={spec} value={values[spec.key]} onChange={(v) => set(spec.key, v)} />
      ))}
    </div>
  )
}

const move = <T,>(list: T[], from: number, to: number) => {
  if (to < 0 || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}

function FieldInput({ spec, value, onChange }: { spec: FieldSpec; value: unknown; onChange: (v: unknown) => void }) {
  const [picking, setPicking] = useState(false)
  const hint = 'hint' in spec && spec.hint ? <span className="block text-xs text-muted-foreground">{spec.hint}</span> : null
  switch (spec.kind) {
    case 'bool':
      return (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-primary"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>
            {spec.label}
            {hint}
          </span>
        </label>
      )
    case 'textarea':
      return (
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <Textarea rows={3} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
          {hint}
        </label>
      )
    case 'number':
      return (
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <Input
            type="number"
            inputMode="numeric"
            min={spec.min}
            max={spec.max}
            value={typeof value === 'number' ? value : ''}
            onChange={(e) => onChange(Math.min(spec.max, Math.max(spec.min, Number(e.target.value) || spec.min)))}
          />
          {hint}
        </label>
      )
    case 'datetime': {
      // Stored as an ISO time with its offset; the input shows the admin's local time
      const local = typeof value === 'string' && value ? toLocalInput(value) : ''
      return (
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <div className="flex gap-2">
            <Input
              type="datetime-local"
              value={local}
              onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : '')}
            />
            {local && (
              <Button type="button" variant="ghost" onClick={() => onChange('')}>
                Clear
              </Button>
            )}
          </div>
          {hint}
        </label>
      )
    }
    case 'select':
      return (
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <select
            className="h-8 w-full rounded-lg border bg-card px-2 text-sm"
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          >
            {spec.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {hint}
        </label>
      )
    case 'image':
      return (
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <div className="flex gap-2">
            <Input
              aria-label={spec.label}
              placeholder="https://… or choose"
              value={String(value ?? '')}
              onChange={(e) => onChange(e.target.value)}
            />
            <Button type="button" variant="outline" onClick={() => setPicking(true)}>
              Choose
            </Button>
          </div>
          {hint}
          <ImagePickerDialog open={picking} onOpenChange={setPicking} onPick={(image) => onChange(image.url)} />
        </div>
      )
    case 'strings': {
      const list = Array.isArray(value) ? (value as string[]) : []
      return (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{spec.label}</legend>
          {list.map((item, i) => (
            <div key={i} className="flex gap-1">
              <Input
                aria-label={`${spec.label} ${String(i + 1)}`}
                value={item}
                onChange={(e) => onChange(list.map((x, j) => (j === i ? e.target.value : x)))}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove"
                onClick={() => onChange(list.filter((_, j) => j !== i))}
              >
                <Trash2Icon />
              </Button>
            </div>
          ))}
          {list.length < spec.max && (
            <Button type="button" variant="outline" size="sm" onClick={() => onChange([...list, ''])}>
              <PlusIcon /> Add
            </Button>
          )}
        </fieldset>
      )
    }
    case 'items': {
      const list = Array.isArray(value) ? (value as Values[]) : []
      return (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{spec.label}</legend>
          {list.map((item, i) => (
            <div key={i} className="space-y-2 rounded-lg border p-3">
              {spec.item.map((f) => (
                <ItemInput
                  key={f.key}
                  field={f}
                  value={item[f.key]}
                  onChange={(v) => onChange(list.map((x, j) => (j === i ? { ...x, [f.key]: v } : x)))}
                />
              ))}
              <div className="flex justify-end gap-1">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" onClick={() => onChange(move(list, i, i - 1))}>
                  <ArrowUpIcon />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" onClick={() => onChange(move(list, i, i + 1))}>
                  <ArrowDownIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove"
                  onClick={() => onChange(list.filter((_, j) => j !== i))}
                >
                  <Trash2Icon />
                </Button>
              </div>
            </div>
          ))}
          {list.length < spec.max && (
            <Button type="button" variant="outline" size="sm" onClick={() => onChange([...list, { ...spec.blank }])}>
              <PlusIcon /> Add
            </Button>
          )}
        </fieldset>
      )
    }
    default:
      return (
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{spec.label}</span>
          <Input
            type={spec.kind === 'url' ? 'url' : 'text'}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
          {hint}
        </label>
      )
  }
}

function ItemInput({ field, value, onChange }: { field: ItemField; value: unknown; onChange: (v: unknown) => void }) {
  if (field.kind === 'rating') {
    return (
      <label className="flex items-center gap-2 text-sm">
        <span className="w-20 text-muted-foreground">{field.label}</span>
        <select
          className="h-8 rounded-lg border bg-card px-2"
          value={String(value ?? 5)}
          onChange={(e) => onChange(Number(e.target.value))}
        >
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {'★'.repeat(n)}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{field.label}</span>
      {field.kind === 'textarea' ? (
        <Textarea rows={2} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  )
}

function toLocalInput(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
