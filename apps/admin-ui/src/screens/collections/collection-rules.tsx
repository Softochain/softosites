import { useController, type Control } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const FIELDS = [
  ['title', 'Title'],
  ['tag', 'Tag'],
  ['vendor', 'Vendor'],
  ['type', 'Type'],
  ['price', 'Price'],
  ['compare_at_price', 'Compare-at price'],
  ['stock', 'Inventory stock'],
  ['status', 'Status'],
] as const
const OPERATORS = [
  ['equals', 'is equal to'],
  ['not_equals', 'is not equal to'],
  ['contains', 'contains'],
  ['not_contains', 'does not contain'],
  ['starts_with', 'starts with'],
  ['ends_with', 'ends with'],
  ['greater_than', 'is greater than'],
  ['less_than', 'is less than'],
  ['is_set', 'is set'],
  ['is_not_set', 'is not set'],
] as const

type Rules = {
  match: 'all' | 'any'
  conditions: { field: (typeof FIELDS)[number][0]; operator: (typeof OPERATORS)[number][0]; value?: string }[]
}

const blank = (): Rules => ({ match: 'all', conditions: [{ field: 'tag', operator: 'equals', value: '' }] })
const selectClass = 'h-8 rounded-md border bg-background px-2 text-sm'

// Manual collection when off; with rules the products follow them and can't be added by hand
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function CollectionRulesEditor({ control }: { control: Control<any> }) {
  const { field } = useController({ control, name: 'rules' })
  const rules = (field.value ?? null) as Rules | null
  const set = (next: Rules | null) => field.onChange(next)
  const change = (i: number, patch: Partial<Rules['conditions'][number]>) =>
    set({ ...rules!, conditions: rules!.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) })

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input
          type="checkbox"
          className="size-4 accent-brand"
          checked={rules != null}
          onChange={(e) => set(e.target.checked ? blank() : null)}
        />
        Automatic collection
      </label>
      {rules ? (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm">
            Products must match
            <select className={selectClass} value={rules.match} onChange={(e) => set({ ...rules, match: e.target.value as 'all' | 'any' })}>
              <option value="all">all</option>
              <option value="any">any</option>
            </select>
            of these conditions
          </p>
          {rules.conditions.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select className={selectClass} value={c.field} onChange={(e) => change(i, { field: e.target.value as Rules['conditions'][number]['field'] })}>
                {FIELDS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <select className={selectClass} value={c.operator} onChange={(e) => change(i, { operator: e.target.value as Rules['conditions'][number]['operator'] })}>
                {OPERATORS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              {c.operator !== 'is_set' && c.operator !== 'is_not_set' && (
                <Input className="h-8 w-48" value={c.value ?? ''} onChange={(e) => change(i, { value: e.target.value })} />
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={rules.conditions.length === 1}
                onClick={() => set({ ...rules, conditions: rules.conditions.filter((_, j) => j !== i) })}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={rules.conditions.length >= 20}
            onClick={() => set({ ...rules, conditions: [...rules.conditions, { field: 'tag', operator: 'equals', value: '' }] })}
          >
            Add condition
          </Button>
          <p className="text-xs text-muted-foreground">Prices are in your shop currency, e.g. 30 means 30.00. Products join and leave on their own as they change.</p>
        </div>
      ) : null}
    </div>
  )
}
