// Create a landing page: pick a template, then the product (or products) it sells. The template writes the page's
// sections for them; everything stays editable afterwards.
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CheckIcon, SearchIcon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/admin/page-header'
import { ProductThumb } from '@/components/admin/product-thumb'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { formatMoney } from '@/lib/money'
import { client, orpc } from '@/lib/orpc'
import { cn } from 'cn'

type Picked = { id: string; title: string; image: string | null; priceCents: number }

function useDebounced(value: string, ms = 250) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return debounced
}

export function LandingNew({ currency }: { currency: string }) {
  const navigate = useNavigate()
  const { data: templates } = useQuery(orpc.admin.landingPages.templates.queryOptions())
  const [templateId, setTemplateId] = useState('single-long')
  const [picked, setPicked] = useState<Picked[]>([])
  const [language, setLanguage] = useState<'bn' | 'en'>('bn')
  const [title, setTitle] = useState('')
  const template = templates?.find((t) => t.id === templateId)
  const max = template?.products.max ?? 1
  const min = template?.products.min ?? 1

  // A single-product template keeps only the first product picked
  useEffect(() => {
    if (picked.length > max) setPicked((p) => p.slice(0, max))
  }, [max, picked.length])

  const create = useMutation({
    mutationFn: () =>
      client.admin.landingPages.createFromTemplate({
        template: templateId,
        products: picked.map((p) => ({ productId: p.id })),
        title: title.trim() || undefined,
        language,
      }),
    onSuccess: (page) => {
      toast.success('Landing page created')
      navigate({ to: '/admin/online-store/landing-pages/$id', params: { id: page.id }, replace: true })
    },
    onError: (e) => toast.error(e.message),
  })

  const toggle = (p: Picked) =>
    setPicked((list) =>
      list.some((x) => x.id === p.id)
        ? list.filter((x) => x.id !== p.id)
        : max === 1
          ? [p]
          : list.length >= max
            ? list
            : [...list, p],
    )

  const ready = picked.length >= min && picked.length <= max

  return (
    <div className="space-y-4">
      <PageHeader back={{ to: '/admin/online-store/landing-pages', label: 'Landing pages' }} title="Create landing page" />

      <Card>
        <CardHeader>
          <CardTitle>1. Template</CardTitle>
          <CardDescription>Each one is built for a kind of ad. You can switch sections on and off later.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates?.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTemplateId(t.id)}
                aria-pressed={t.id === templateId}
                className={cn(
                  'rounded-lg border p-3 text-left transition-colors hover:bg-muted/60',
                  t.id === templateId && 'border-primary ring-2 ring-primary/30',
                )}
              >
                <span className="flex items-center justify-between gap-2 font-medium">
                  {t.name}
                  {t.id === templateId && <CheckIcon className="size-4 text-primary" />}
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">{t.description}</span>
                <span className="mt-2 block text-xs text-muted-foreground">
                  {t.products.min === t.products.max
                    ? `${String(t.products.min)} product`
                    : `${String(t.products.min)}–${String(t.products.max)} products`}{' '}
                  · {t.bestFor}
                </span>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. {max === 1 ? 'Product' : 'Products'}</CardTitle>
          <CardDescription>
            {max === 1
              ? 'The product this page sells. Its photos, price, variants and stock come from the catalog.'
              : `Pick ${String(min)} to ${String(max)} products, in the order the page shows them.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {picked.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {picked.map((p, i) => (
                <li key={p.id} className="flex items-center gap-3 p-2">
                  <span className="w-5 text-center text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                  <ProductThumb src={p.image ?? undefined} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{p.title}</span>
                  <span className="text-sm text-muted-foreground tabular-nums">{formatMoney(p.priceCents, currency)}</span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${p.title}`} onClick={() => toggle(p)}>
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <ProductSearch picked={picked} onToggle={toggle} currency={currency} full={max > 1 && picked.length >= max} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3. Language and name</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Page language</span>
            <div className="flex gap-2">
              {(
                [
                  ['bn', 'বাংলা'],
                  ['en', 'English'],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  variant={language === value ? 'default' : 'outline'}
                  onClick={() => setLanguage(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <label className="space-y-1.5">
            <span className="text-sm font-medium">Name (only you see it)</span>
            <Input value={title} placeholder={picked[0]?.title ?? 'Eid offer'} onChange={(e) => setTitle(e.target.value)} />
          </label>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button size="lg" disabled={!ready || create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Creating…' : 'Create and edit'}
        </Button>
      </div>
    </div>
  )
}

function ProductSearch({
  picked,
  onToggle,
  currency,
  full,
}: {
  picked: Picked[]
  onToggle: (p: Picked) => void
  currency: string
  full: boolean
}) {
  const [text, setText] = useState('')
  const search = useDebounced(text.trim())
  // The first products show before anything is typed, so a small shop can pick without searching
  const { data, isFetching } = useQuery(
    orpc.admin.products.list.queryOptions({ input: { limit: 12, offset: 0, search: search || undefined } }),
  )
  const items = data?.items ?? []
  return (
    <div className="space-y-2">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search products"
          placeholder="Search products"
          className="pl-8"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border">
        {items.length === 0 && (
          <li className="p-3 text-sm text-muted-foreground">{isFetching ? 'Searching…' : 'No products found.'}</li>
        )}
        {items.map((product) => {
          const on = picked.some((p) => p.id === product.id)
          const price = Math.min(...product.variants.map((v) => v.priceCents))
          return (
            <li key={product.id}>
              <button
                type="button"
                disabled={full && !on}
                onClick={() =>
                  onToggle({
                    id: product.id,
                    title: product.title,
                    image: product.images[0]?.url ?? null,
                    priceCents: Number.isFinite(price) ? price : 0,
                  })
                }
                className="flex w-full items-center gap-3 p-2 text-left hover:bg-muted disabled:opacity-50"
              >
                <ProductThumb src={product.images[0]?.url} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{product.title}</span>
                {product.status !== 'active' && <span className="text-xs text-muted-foreground">{product.status}</span>}
                <span className="text-sm text-muted-foreground tabular-nums">
                  {Number.isFinite(price) ? formatMoney(price, currency) : ''}
                </span>
                <span
                  className={cn(
                    'flex size-5 items-center justify-center rounded border',
                    on && 'border-primary bg-primary text-primary-foreground',
                  )}
                >
                  {on && <CheckIcon className="size-3.5" />}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
