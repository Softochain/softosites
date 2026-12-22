// SoftoChain: the Bangladesh address at checkout. Division → district → upazila/thana → area, each a searchable list
// (type in English or Bangla) over the bundled dataset, which loads only when the buyer ships to Bangladesh.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { REQUIRED_MARK } from '@/components/admin/form'
import { useSay } from './say-context'

type Geo = typeof import('@shopnex/cart/bd')
let geoPromise: Promise<Geo> | null = null
/** The dataset (~70 KB), fetched once, the first time a Bangladesh address is asked for */
export const loadBdGeo = () => (geoPromise ??= import('@shopnex/cart/bd'))

export function useBdGeo(enabled: boolean) {
  const [geo, setGeo] = useState<Geo | null>(null)
  useEffect(() => {
    if (!enabled || geo) return
    let live = true
    void loadBdGeo().then((g) => live && setGeo(g))
    return () => {
      live = false
    }
  }, [enabled, geo])
  return geo
}

export type BdValue = { division: string; district: string; thana: string; area: string }
export type BdErrors = Partial<Record<keyof BdValue, string | undefined>>

export function BdAddressPicker({
  value,
  onChange,
  errors,
}: {
  value: BdValue
  /** Called with the whole new value; a parent change clears what was below it */
  onChange: (next: BdValue) => void
  errors: BdErrors
}) {
  const { say } = useSay()
  const geo = useBdGeo(true)
  if (!geo) return <p className="text-sm text-muted-foreground">{say('form.loadingAreas')}</p>

  const named = (i: { id: string; name: string; nameBn: string }) => ({
    id: i.id,
    name: i.name,
    nameBn: i.nameBn,
    label: i.nameBn ? `${i.name} · ${i.nameBn}` : i.name,
  })
  const divisions = geo.bdDivisions.map(named)
  const districts = (value.division ? geo.districtsOf(value.division) : geo.bdDistricts).map(named)
  const thanas = value.district ? geo.thanasOf(value.district).map(named) : []
  const areas = value.thana
    ? geo.areasOf(value.thana).map((a) => ({ id: a.name, name: a.name, nameBn: '', label: `${a.name} (${a.postcode})` }))
    : []

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SearchSelect
        name="bdDistrict"
        label={say('form.district')}
        required
        items={districts}
        value={value.district}
        error={errors.district}
        // Choosing a district first is the quick way: its division follows
        onChange={(id) =>
          onChange({ division: geo.bdDistrict(id)?.divisionId ?? value.division, district: id, thana: '', area: '' })
        }
      />
      <SearchSelect
        name="bdDivision"
        label={say('form.division')}
        required
        items={divisions}
        value={value.division}
        error={errors.division}
        onChange={(id) =>
          onChange(
            geo.bdDistrict(value.district)?.divisionId === id
              ? { ...value, division: id }
              : { division: id, district: '', thana: '', area: '' },
          )
        }
      />
      <SearchSelect
        name="bdThana"
        label={say('form.thana')}
        required
        items={thanas}
        value={value.thana}
        error={errors.thana}
        disabled={!value.district}
        onChange={(id) => onChange({ ...value, thana: id, area: '' })}
      />
      <SearchSelect
        name="bdArea"
        label={say('form.area')}
        items={areas}
        value={value.area}
        error={errors.area}
        disabled={!value.thana || areas.length === 0}
        onChange={(id) => onChange({ ...value, area: id })}
      />
    </div>
  )
}

type Item = { id: string; name: string; nameBn: string; label: string }

// A combobox: shows the choice, and when focused filters the list by what is typed. Keyboard: ↑ ↓ Enter Escape.
function SearchSelect({
  name,
  label,
  items,
  value,
  onChange,
  required,
  disabled,
  error,
}: {
  name: string
  label: string
  items: Item[]
  value: string
  onChange: (id: string) => void
  required?: boolean
  disabled?: boolean
  error?: string
}) {
  const { say } = useSay()
  const id = useId()
  const listId = `${id}-list`
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const chosen = items.find((i) => i.id === value)
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items.slice(0, 80)
    const starts: Item[] = []
    const contains: Item[] = []
    for (const item of items) {
      const n = item.name.toLowerCase()
      if (n.startsWith(q) || item.nameBn.startsWith(q)) starts.push(item)
      else if (n.includes(q) || item.nameBn.includes(q)) contains.push(item)
    }
    return [...starts, ...contains].slice(0, 80)
  }, [items, query])

  const pick = (item: Item) => {
    onChange(item.id)
    setOpen(false)
    setQuery('')
  }

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id} className={required ? REQUIRED_MARK : undefined}>
        {label}
      </FieldLabel>
      <div
        ref={box}
        className="relative"
        onBlur={(e) => {
          if (!box.current?.contains(e.relatedTarget as Node | null)) {
            setOpen(false)
            setQuery('')
          }
        }}
      >
        <input
          id={id}
          name={name}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          disabled={disabled}
          placeholder={say('form.searchPlaceholder')}
          value={open ? query : (chosen?.label ?? '')}
          onFocus={() => {
            setOpen(true)
            setActive(0)
          }}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => Math.min(a + 1, matches.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter' && open) {
              e.preventDefault()
              const item = matches[active]
              if (item) pick(item)
            } else if (e.key === 'Escape') {
              setOpen(false)
              setQuery('')
            }
          }}
          className="h-11 w-full rounded-md border bg-background px-3 text-base disabled:opacity-50 sm:h-9 sm:text-sm"
        />
        {open && !disabled && (
          <ul
            id={listId}
            role="listbox"
            className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border bg-background py-1 shadow-md"
          >
            {matches.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{say('form.noMatches')}</li>}
            {matches.map((item, i) => (
              <li
                key={item.id}
                role="option"
                aria-selected={item.id === value}
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(item)}
                className={`cursor-pointer px-3 py-2.5 text-sm sm:py-1.5 ${i === active ? 'bg-muted' : ''} ${item.id === value ? 'font-medium' : ''}`}
              >
                {item.label}
              </li>
            ))}
          </ul>
        )}
      </div>
      <FieldError errors={error ? [{ message: error }] : []} />
    </Field>
  )
}
