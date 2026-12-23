import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { SearchInput } from '@/components/admin/search-input'
import { Button } from '@/components/ui/button'
import { orpc } from '@/lib/orpc'

// Pick products or collections by id. Names of picked products are remembered locally for display.
export function ScopePicker({
  kind,
  value,
  onChange,
}: {
  kind: 'products' | 'collections'
  value: string[]
  onChange: (ids: string[]) => void
}) {
  const [search, setSearch] = useState('')
  const [names, setNames] = useState<Record<string, string>>({})
  const collections = useQuery({
    ...orpc.admin.collections.list.queryOptions({ input: { limit: 100 } }),
    enabled: kind === 'collections',
  })
  const products = useQuery({
    ...orpc.admin.products.list.queryOptions({ input: { limit: 20, search } }),
    enabled: kind === 'products' && search !== '',
  })

  const options: { id: string; title: string }[] =
    kind === 'collections'
      ? (collections.data ?? []).map((c) => ({ id: c.id, title: c.title }))
      : (products.data?.items ?? []).map((p) => ({ id: p.id, title: p.title }))
  const add = (o: { id: string; title: string }) => {
    setNames((n) => ({ ...n, [o.id]: o.title }))
    onChange([...value, o.id])
  }
  const label = (id: string) => names[id] ?? collections.data?.find((c) => c.id === id)?.title ?? id.slice(0, 8)

  return (
    <div className="space-y-2">
      {kind === 'products' && <SearchInput value={search} onSearch={setSearch} placeholder="Search products to add" />}
      <ul className="space-y-1">
        {options
          .filter((o) => !value.includes(o.id))
          .map((o) => (
            <li key={o.id} className="flex items-center justify-between text-sm">
              <span>{o.title}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => add(o)}>
                Add
              </Button>
            </li>
          ))}
      </ul>
      {value.length > 0 && (
        <ul className="space-y-1 border-t pt-2">
          {value.map((id) => (
            <li key={id} className="flex items-center justify-between text-sm">
              <span className="font-medium">{label(id)}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(value.filter((v) => v !== id))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
