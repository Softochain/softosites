// Edit a landing page: its sections (switch on and off, reorder, edit), the page's settings, its products, its search
// listing and publishing, beside a live preview at phone width. Also the orders the page brought in.
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  MonitorIcon,
  PlusIcon,
  SmartphoneIcon,
  Trash2Icon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  SECTION_TYPES,
  landingDocument,
  landingSection,
  type LandingDocument,
  type LandingSection,
  type SectionType,
} from '@shopnex/landing/contract'
import { PageHeader } from '@/components/admin/page-header'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { LoadError } from '@/components/not-found'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime, orderName } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { client, orpc, type Outputs } from '@/lib/orpc'
import { cn } from 'cn'
import { SECTION_LABELS } from './section-fields'
import { SectionEditor } from './section-editor'

type Landing = Outputs['admin']['landingPages']['get']
type Ref = { productId: string; highlight: string | null }

const back = { to: '/admin/online-store/landing-pages', label: 'Landing pages' } as const

type Draft = {
  title: string
  slug: string
  document: LandingDocument
  products: Ref[]
  seoTitle: string
  seoDescription: string
  ogImage: string
  noindex: boolean
}

const toDraft = (p: Landing): Draft => ({
  title: p.title,
  slug: p.slug,
  document: landingDocument.parse(p.document ?? {}),
  products: (p.products as Ref[]).map((r) => ({ productId: r.productId, highlight: r.highlight ?? null })),
  seoTitle: p.seoTitle ?? '',
  seoDescription: p.seoDescription ?? '',
  ogImage: p.ogImage ?? '',
  noindex: p.noindex,
})

export function LandingEditor({ id, currency, storefrontUrl }: { id: string; currency: string; storefrontUrl: string | null }) {
  const { data, error } = useQuery(orpc.admin.landingPages.get.queryOptions({ input: { id } }))
  if (error) return <LoadError error={error} noun="Landing page" back={back} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return <Editor key={data.id} page={data} currency={currency} storefrontUrl={storefrontUrl} />
}

function useDebouncedValue<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

let added = 0
function newSection(type: SectionType, language: 'bn' | 'en'): LandingSection {
  const id = `${type}-${Date.now().toString(36)}${String(++added)}`
  const required: Record<string, unknown> =
    type === 'hero' ? { headline: language === 'bn' ? 'শিরোনাম লিখুন' : 'Write a headline' } : {}
  return landingSection.parse({ id, type, ...required })
}

function Editor({ page, currency, storefrontUrl }: { page: Landing; currency: string; storefrontUrl: string | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [saved, setSaved] = useState(() => toDraft(page))
  const [draft, setDraft] = useState(saved)
  const [open, setOpen] = useState<string | null>(null)
  const [tab, setTab] = useState<'page' | 'orders'>('page')
  const [width, setWidth] = useState<'phone' | 'desktop'>('phone')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved])
  const live = page.status === 'published'
  const url = `${storefrontUrl ?? ''}/lp/${page.slug}`

  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.landingPages.key() })
  const setDoc = (fn: (d: LandingDocument) => LandingDocument) => setDraft((d) => ({ ...d, document: fn(d.document) }))
  const setSection = (i: number, s: LandingSection) =>
    setDoc((d) => ({ ...d, sections: d.sections.map((x, j) => (j === i ? s : x)) }))
  const moveSection = (i: number, to: number) =>
    setDoc((d) => {
      if (to < 0 || to >= d.sections.length) return d
      const sections = [...d.sections]
      const [s] = sections.splice(i, 1)
      sections.splice(to, 0, s!)
      return { ...d, sections }
    })
  const setSettings = (patch: Partial<LandingDocument['settings']>) =>
    setDoc((d) => ({ ...d, settings: { ...d.settings, ...patch } }))

  // Live preview: the page as buyers would see it, with what is typed here, a moment after typing stops
  const previewInput = useDebouncedValue({ document: draft.document, products: draft.products }, 500)
  const preview = useQuery({
    queryKey: ['landing-preview', page.id, previewInput],
    queryFn: () => {
      const doc = landingDocument.safeParse(previewInput.document)
      return client.admin.landingPages.preview({
        id: page.id,
        document: doc.success ? doc.data : undefined,
        products: previewInput.products.map((p) => ({ productId: p.productId, highlight: p.highlight || null })),
      })
    },
    placeholderData: (prev) => prev,
  })

  const save = useMutation({
    mutationFn: async (extra: { published?: boolean } = {}) => {
      const doc = landingDocument.safeParse(draft.document)
      if (!doc.success) {
        const issue = doc.error.issues[0]
        const at = issue?.path[0] === 'sections' ? draft.document.sections[Number(issue.path[1])] : null
        throw new Error(`${at ? `${SECTION_LABELS[at.type]}: ` : ''}${issue?.message ?? 'Check the page'}`)
      }
      return client.admin.landingPages.update({
        id: page.id,
        title: draft.title,
        slug: draft.slug,
        document: doc.data,
        products: draft.products.map((p) => ({ productId: p.productId, highlight: p.highlight || null })),
        seo: { title: draft.seoTitle || null, description: draft.seoDescription || null, image: draft.ogImage || null },
        noindex: draft.noindex,
        ...extra,
      })
    },
    onSuccess: async (row, extra) => {
      queryClient.setQueryData(orpc.admin.landingPages.get.queryKey({ input: { id: page.id } }), row)
      const next = toDraft(row)
      setSaved(next)
      setDraft(next)
      await refresh()
      toast.success(
        extra?.published === true ? 'Published' : extra?.published === false ? 'Unpublished: now a draft' : 'Saved',
      )
    },
    onError: (e) => toast.error(e.message),
  })

  const duplicate = useMutation({
    mutationFn: () => client.admin.landingPages.duplicate({ id: page.id }),
    onSuccess: async (copy) => {
      await refresh()
      toast.success('Copied as a draft')
      navigate({ to: '/admin/online-store/landing-pages/$id', params: { id: copy.id } })
    },
    onError: (e) => toast.error(e.message),
  })

  const remove = useMutation({
    mutationFn: () => client.admin.landingPages.delete({ id: page.id }),
    onSuccess: async () => {
      await refresh()
      toast.success('Landing page deleted')
      navigate({ to: back.to })
    },
    onError: (e) => toast.error(e.message),
  })

  const present = new Set(draft.document.sections.map((s) => s.type))
  const addable = SECTION_TYPES.filter((t) => t !== 'order' || !present.has('order'))

  return (
    <div className="space-y-4">
      <PageHeader
        back={back}
        title={
          <span className="flex items-center gap-2">
            {page.title}
            <Badge variant={live ? 'default' : 'outline'}>{live ? 'Live' : 'Draft'}</Badge>
          </span>
        }
        actions={
          <>
            {live && storefrontUrl && (
              <Button variant="ghost" size="sm" nativeButton={false} render={<a href={url} target="_blank" rel="noopener" />}>
                <ExternalLinkIcon /> View
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>
              <CopyIcon /> Duplicate
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
            <Button size="sm" onClick={() => save.mutate({ published: !live })} disabled={save.isPending}>
              {live ? 'Unpublish' : 'Publish'}
            </Button>
          </>
        }
      />
      <UnsavedBar dirty={dirty} saving={save.isPending} onDiscard={() => setDraft(saved)} onSave={() => save.mutate({})} />

      <div className="flex gap-1 border-b">
        {(
          [
            ['page', 'Page'],
            ['orders', 'Orders'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setTab(value)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              tab === value ? 'border-primary font-medium' : 'border-transparent text-muted-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'orders' ? (
        <LandingOrders id={page.id} currency={currency} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Sections</CardTitle>
                <CardDescription>Top to bottom, as buyers scroll. Hidden sections stay here for later.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {draft.document.sections.map((s, i) => (
                  <div key={s.id} className={cn('rounded-lg border', !s.enabled && 'opacity-60')}>
                    <div className="flex items-center gap-1 p-2">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium"
                        onClick={() => setOpen(open === s.id ? null : s.id)}
                        aria-expanded={open === s.id}
                      >
                        <ChevronDownIcon className={cn('size-4 transition-transform', open !== s.id && '-rotate-90')} />
                        <span className="truncate">{SECTION_LABELS[s.type]}</span>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={s.enabled ? 'Hide section' : 'Show section'}
                        onClick={() => setSection(i, { ...s, enabled: !s.enabled })}
                      >
                        {s.enabled ? <EyeIcon /> : <EyeOffIcon />}
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" onClick={() => moveSection(i, i - 1)}>
                        <ArrowUpIcon />
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" onClick={() => moveSection(i, i + 1)}>
                        <ArrowDownIcon />
                      </Button>
                      {s.type !== 'order' && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Remove section"
                          onClick={() => setDoc((d) => ({ ...d, sections: d.sections.filter((_, j) => j !== i) }))}
                        >
                          <Trash2Icon />
                        </Button>
                      )}
                    </div>
                    {open === s.id && (
                      <div className="border-t p-3">
                        <SectionEditor section={s} onChange={(next) => setSection(i, next)} />
                      </div>
                    )}
                  </div>
                ))}
                <div className="flex items-center gap-2 pt-1">
                  <select
                    aria-label="Section to add"
                    className="h-8 flex-1 rounded-lg border bg-card px-2 text-sm"
                    defaultValue=""
                    onChange={(e) => {
                      const type = e.target.value as SectionType
                      if (!type) return
                      const s = newSection(type, draft.document.settings.language)
                      // New sections go just above the order form, where most content belongs
                      setDoc((d) => {
                        const at = d.sections.findIndex((x) => x.type === 'order')
                        const sections = [...d.sections]
                        sections.splice(at === -1 ? sections.length : at, 0, s)
                        return { ...d, sections }
                      })
                      setOpen(s.id)
                      e.target.value = ''
                    }}
                  >
                    <option value="">Add a section…</option>
                    {addable.map((t) => (
                      <option key={t} value={t}>
                        {SECTION_LABELS[t]}
                      </option>
                    ))}
                  </select>
                  <PlusIcon className="size-4 text-muted-foreground" />
                </div>
              </CardContent>
            </Card>

            <ProductsCard draft={draft} setDraft={setDraft} />

            <Card>
              <CardHeader>
                <CardTitle>Page settings</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">Accent colour</span>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      aria-label="Accent colour"
                      className="h-8 w-10 rounded border"
                      value={draft.document.settings.accent}
                      onChange={(e) => setSettings({ accent: e.target.value })}
                    />
                    <Input value={draft.document.settings.accent} onChange={(e) => setSettings({ accent: e.target.value })} />
                  </div>
                </label>
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">Language</span>
                  <select
                    className="h-8 w-full rounded-lg border bg-card px-2 text-sm"
                    value={draft.document.settings.language}
                    onChange={(e) => setSettings({ language: e.target.value as 'bn' | 'en' })}
                  >
                    <option value="bn">বাংলা</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">Phone (Call to order)</span>
                  <Input inputMode="tel" value={draft.document.settings.phone} onChange={(e) => setSettings({ phone: e.target.value })} />
                </label>
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">WhatsApp</span>
                  <Input inputMode="tel" value={draft.document.settings.whatsapp} onChange={(e) => setSettings({ whatsapp: e.target.value })} />
                </label>
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">Sticky button text</span>
                  <Input value={draft.document.settings.stickyLabel} onChange={(e) => setSettings({ stickyLabel: e.target.value })} />
                </label>
                <label className="space-y-1.5">
                  <span className="text-sm font-medium">Footer line</span>
                  <Input value={draft.document.settings.footerText} onChange={(e) => setSettings({ footerText: e.target.value })} />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={draft.document.settings.stickyCta}
                    onChange={(e) => setSettings({ stickyCta: e.target.checked })}
                  />
                  Sticky order button on phones
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={draft.document.settings.showHeader}
                    onChange={(e) => setSettings({ showHeader: e.target.checked })}
                  />
                  Shop name and logo at the top
                </label>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Address and search listing</CardTitle>
                <CardDescription>
                  Ad pages are hidden from search engines unless you allow it, so they don&apos;t compete with your
                  product pages.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">Name (only you see it)</span>
                  <Input value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">URL</span>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-sm text-muted-foreground">/lp/</span>
                    <Input
                      className="font-mono"
                      value={draft.slug}
                      onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') }))}
                    />
                  </div>
                  <span className="block text-xs text-muted-foreground">
                    Changing it breaks links in ads already running.
                  </span>
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">Title in search and when shared</span>
                  <Input
                    value={draft.seoTitle}
                    placeholder={draft.title}
                    onChange={(e) => setDraft((d) => ({ ...d, seoTitle: e.target.value }))}
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">Description</span>
                  <Textarea
                    rows={2}
                    value={draft.seoDescription}
                    onChange={(e) => setDraft((d) => ({ ...d, seoDescription: e.target.value }))}
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">Share image</span>
                  <Input
                    placeholder="Empty: the product's first photo"
                    value={draft.ogImage}
                    onChange={(e) => setDraft((d) => ({ ...d, ogImage: e.target.value }))}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={draft.noindex}
                    onChange={(e) => setDraft((d) => ({ ...d, noindex: e.target.checked }))}
                  />
                  Hide from search engines (noindex)
                </label>
              </CardContent>
            </Card>
          </div>

          <div className="lg:sticky lg:top-4 lg:self-start">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle>Preview</CardTitle>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={width === 'phone' ? 'secondary' : 'ghost'}
                    aria-label="Phone width"
                    onClick={() => setWidth('phone')}
                  >
                    <SmartphoneIcon />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={width === 'desktop' ? 'secondary' : 'ghost'}
                    aria-label="Desktop width"
                    onClick={() => setWidth('desktop')}
                  >
                    <MonitorIcon />
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <PreviewFrame html={preview.data?.html} width={width} loading={preview.isFetching} />
                {preview.error && <p className="mt-2 text-sm text-destructive">{preview.error.message}</p>}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {page.title}?</DialogTitle>
            <DialogDescription>
              The link stops working, so ads that point to it will show a missing page. Orders it brought in stay.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete landing page
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// The preview renders in a sandbox: its own scripts run (countdown, options), nothing reaches the admin
function PreviewFrame({ html, width, loading }: { html: string | undefined; width: 'phone' | 'desktop'; loading: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null)
  return (
    <div className={cn('relative mx-auto overflow-hidden rounded-xl border bg-muted', width === 'phone' ? 'w-[390px] max-w-full' : 'w-full')}>
      {html ? (
        <iframe
          ref={ref}
          title="Landing page preview"
          sandbox="allow-scripts"
          srcDoc={html}
          className="block h-[720px] w-full bg-white"
        />
      ) : (
        <Skeleton className="h-[720px] w-full" />
      )}
      {loading && <span className="absolute top-2 right-2 rounded bg-background/80 px-2 py-0.5 text-xs">Updating…</span>}
    </div>
  )
}

function ProductsCard({ draft, setDraft }: { draft: Draft; setDraft: (fn: (d: Draft) => Draft) => void }) {
  const found = useQueries({
    queries: draft.products.map((p) => orpc.admin.products.get.queryOptions({ input: { id: p.productId } })),
  })
  const titles = new Map(found.flatMap((q) => (q.data ? [[q.data.id, q.data.title] as const] : [])))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Products</CardTitle>
        <CardDescription>
          Photos, prices, variants and stock come live from the catalog. A short label shows on a product&apos;s card.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {draft.products.map((p, i) => (
          <div key={p.productId} className="flex items-center gap-2">
            <Link
              to="/admin/products/$id"
              params={{ id: p.productId }}
              className="min-w-0 flex-1 truncate text-sm font-medium hover:underline"
            >
              {titles.get(p.productId) ?? 'Product'}
            </Link>
            <Input
              aria-label="Label"
              className="w-40"
              placeholder="Label, like Best seller"
              value={p.highlight ?? ''}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  products: d.products.map((x, j) => (j === i ? { ...x, highlight: e.target.value } : x)),
                }))
              }
            />
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function LandingOrders({ id, currency }: { id: string; currency: string }) {
  const { data, isPending, error } = useQuery(orpc.admin.landingPages.orders.queryOptions({ input: { id } }))
  if (error) return <p className="text-sm text-destructive">{error.message}</p>
  if (isPending) return <Skeleton className="h-40 w-full" />
  if (data.length === 0)
    return <p className="py-8 text-center text-sm text-muted-foreground">No orders from this page yet.</p>
  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr className="border-b">
              <th className="p-3 font-medium">Order</th>
              <th className="p-3 font-medium">Date</th>
              <th className="p-3 font-medium">Source</th>
              <th className="p-3 font-medium">Campaign</th>
              <th className="p-3 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {data.map((o) => {
              const a = (o.attribution ?? {}) as Record<string, string | undefined>
              const source =
                a.utmSource ?? (a.fbclid ? 'facebook (click)' : a.ttclid ? 'tiktok (click)' : a.gclid ? 'google (click)' : '—')
              return (
                <tr key={o.id} className="border-b last:border-0">
                  <td className="p-3">
                    <Link to="/admin/orders/$id" params={{ id: o.orderId }} className="font-medium hover:underline">
                      {orderName(o.orderNumber)}
                    </Link>
                  </td>
                  <td className="p-3 text-muted-foreground">{formatDateTime(o.createdAt)}</td>
                  <td className="p-3">{source}</td>
                  <td className="p-3 text-muted-foreground">{a.utmCampaign ?? '—'}</td>
                  <td className="p-3 text-right tabular-nums">{formatMoney(o.totalCents, o.currency || currency)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  )
}
