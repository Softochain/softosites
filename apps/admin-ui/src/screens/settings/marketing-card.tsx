// Settings → Marketing (SoftoChain, modules/marketing): analytics and ad pixels, site verification, head/body code,
// SEO overrides with a checklist score, redirects and the server-side event log. Owner and admin only (the settings
// layout and the API both check). Access tokens are write-only here: the API answers "set" or "not set", never a value.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import { labelControl } from '@/lib/label-control'
import { orpc, type Outputs } from '@/lib/orpc'

type Settings = Outputs['admin']['marketing']['settings']['get']
type Snippet = Outputs['admin']['marketing']['snippets']['list'][number]
type Platform = 'meta' | 'tiktok' | 'ga4'
type Config = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong')
const selectClass =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

const CONTROLS: unknown[] = [Input, Textarea, 'input', 'select', 'textarea']

function Row({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  const auto = useId()
  const id = htmlFor ?? `${auto}-field`
  const hintId = hint ? `${auto}-hint` : undefined
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {htmlFor ? children : labelControl(children, CONTROLS, id, hintId)}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

function Status({ on, ready }: { on: boolean; ready?: boolean }) {
  if (!on) return <Badge variant="outline">Off</Badge>
  if (ready === false) return <Badge variant="destructive">Needs setup</Badge>
  return <Badge>Active</Badge>
}

// ── the whole page ───────────────────────────────────────────────────────────────────────────────────────────────

export function MarketingSettings() {
  const settings = useQuery(orpc.admin.marketing.settings.get.queryOptions())
  if (settings.error) return <p className="text-sm text-destructive">{settings.error.message}</p>
  if (!settings.data) return <Skeleton className="h-64 w-full" />
  return (
    <>
      <IntegrationsCard key={settings.data.updatedAt?.toString() ?? 'new'} settings={settings.data} />
      <SnippetsCard />
      <SeoCard />
      <RedirectsCard />
      <EventsCard />
    </>
  )
}

// ── integrations, verification and shop-wide SEO (one config, saved together) ────────────────────────────────────

const VERIFICATION: { key: string; label: string; meta: string }[] = [
  { key: 'google', label: 'Google Search Console', meta: 'google-site-verification' },
  { key: 'bing', label: 'Bing Webmaster Tools', meta: 'msvalidate.01' },
  { key: 'meta', label: 'Meta (Facebook) domain verification', meta: 'facebook-domain-verification' },
  { key: 'pinterest', label: 'Pinterest', meta: 'p:domain_verify' },
  { key: 'yandex', label: 'Yandex', meta: 'yandex-verification' },
  { key: 'baidu', label: 'Baidu', meta: 'baidu-site-verification' },
  { key: 'tiktok', label: 'TikTok developers', meta: 'tiktok-developers-site-verification' },
]

function IntegrationsCard({ settings }: { settings: Settings }) {
  const queryClient = useQueryClient()
  const [config, setConfig] = useState<Config>(() => structuredClone(settings.config as Config))
  const [secrets, setSecrets] = useState({ metaAccessToken: '', ga4ApiSecret: '', tiktokAccessToken: '' })
  const [dirty, setDirty] = useState(false)
  const save = useMutation(orpc.admin.marketing.settings.save.mutationOptions())
  const test = useMutation(orpc.admin.marketing.settings.test.mutationOptions())

  const set = (path: string, value: unknown) => {
    setConfig((prev) => {
      const next = structuredClone(prev)
      const keys = path.split('.')
      let at = next
      for (const k of keys.slice(0, -1)) at = at[k] ??= {}
      at[keys.at(-1)!] = value
      return next
    })
    setDirty(true)
  }
  const secret = (name: keyof typeof secrets, value: string) => {
    setSecrets((s) => ({ ...s, [name]: value }))
    setDirty(true)
  }

  async function onSave(clear?: keyof typeof secrets) {
    try {
      const send = Object.fromEntries(
        Object.entries(secrets)
          .filter(([k, v]) => v.trim() !== '' || k === clear)
          .map(([k, v]) => [k, k === clear ? null : v.trim()]),
      )
      const saved = await save.mutateAsync({ config, secrets: send })
      queryClient.setQueryData(orpc.admin.marketing.settings.get.queryKey(), saved)
      setSecrets({ metaAccessToken: '', ga4ApiSecret: '', tiktokAccessToken: '' })
      setDirty(false)
      toast.success('Marketing settings saved')
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  async function onTest(platform: Platform) {
    try {
      const r = await test.mutateAsync({ platform, event: 'Purchase' })
      if (r.ok) toast.success(`${platform.toUpperCase()}: ${r.message}`)
      else toast.error(`${platform.toUpperCase()}: ${r.message}${r.status ? ` (HTTP ${r.status})` : ''}`)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.marketing.settings.events.queryKey() })
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  const s = settings.secrets
  const c = config
  const tokenField = (name: keyof typeof secrets, isSet: boolean, label: string, hint: ReactNode) => (
    <Row label={label} hint={hint}>
      <div className="flex gap-2">
        <Input
          type="password"
          autoComplete="off"
          placeholder={isSet ? '•••••••• saved — type to replace' : 'Paste it here'}
          value={secrets[name]}
          onChange={(e) => secret(name, e.target.value)}
        />
        {isSet && (
          <Button type="button" variant="ghost" onClick={() => onSave(name)} disabled={save.isPending}>
            Remove
          </Button>
        )}
      </div>
    </Row>
  )
  const testButton = (platform: Platform, ready: boolean) => (
    <Button type="button" variant="outline" size="sm" disabled={!ready || dirty || test.isPending} onClick={() => onTest(platform)} title={dirty ? 'Save first' : undefined}>
      {test.isPending && test.variables?.platform === platform ? 'Sending…' : 'Send test event'}
    </Button>
  )

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Analytics and ad pixels</CardTitle>
          <CardDescription>
            Track PageView, ViewContent, AddToCart, InitiateCheckout, Purchase and Lead on every page and landing page. The
            browser pixel and the server send each event with the same event ID, so the platform counts it once.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-8">
          {/* GA4 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">Google Analytics 4</h3>
              <Status on={c.ga4.enabled} ready={!!c.ga4.measurementId} />
            </div>
            <Toggle checked={c.ga4.enabled} onChange={(v) => set('ga4.enabled', v)} label="Use Google Analytics 4" />
            <Row label="Measurement ID" hint="Admin → Data streams → your web stream, e.g. G-ABC123XYZ">
              <Input value={c.ga4.measurementId} placeholder="G-XXXXXXXXXX" onChange={(e) => set('ga4.measurementId', e.target.value.trim())} />
            </Row>
            <Toggle checked={c.ga4.serverSide} onChange={(v) => set('ga4.serverSide', v)} label="Also send purchases from the server (Measurement Protocol)" hint="Counts orders even when an ad blocker stops the browser tag." />
            {c.ga4.serverSide && tokenField('ga4ApiSecret', s.ga4, 'Measurement Protocol API secret', 'Data stream → Measurement Protocol API secrets → Create.')}
            <div className="flex items-center gap-2">
              {testButton('ga4', !!c.ga4.measurementId && s.ga4 && c.ga4.serverSide)}
              <span className="text-xs text-muted-foreground">Checked against Google’s validation server; nothing is recorded.</span>
            </div>
          </section>

          {/* GTM */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">Google Tag Manager</h3>
              <Status on={c.gtm.enabled} ready={!!c.gtm.containerId} />
            </div>
            <Toggle checked={c.gtm.enabled} onChange={(v) => set('gtm.enabled', v)} label="Use Google Tag Manager" />
            <Row label="Container ID" hint="Events reach the data layer as softo.PageView, softo.AddToCart… with event_id and ecommerce.">
              <Input value={c.gtm.containerId} placeholder="GTM-XXXXXXX" onChange={(e) => set('gtm.containerId', e.target.value.trim().toUpperCase())} />
            </Row>
            <p className="text-xs text-muted-foreground">
              The head and body snippets are added for you. Leave out GTM’s own snippet from custom code, or it loads twice.
            </p>
          </section>

          {/* Meta */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">Meta Pixel and Conversions API</h3>
              <Status on={c.meta.enabled} ready={!!c.meta.pixelId && (!c.meta.serverSide || s.meta)} />
            </div>
            <Toggle checked={c.meta.enabled} onChange={(v) => set('meta.enabled', v)} label="Use the Meta Pixel" />
            <Row label="Pixel (dataset) ID" hint="Events Manager → Data sources → your pixel.">
              <Input value={c.meta.pixelId} inputMode="numeric" placeholder="123456789012345" onChange={(e) => set('meta.pixelId', e.target.value.trim())} />
            </Row>
            <Toggle checked={c.meta.serverSide} onChange={(v) => set('meta.serverSide', v)} label="Also send events from the server (Conversions API)" hint="Email and phone are hashed (SHA-256) before they leave the server; fbp, fbc and the click ID go along." />
            {c.meta.serverSide && (
              <>
                {tokenField('metaAccessToken', s.meta, 'Conversions API access token', 'Events Manager → your pixel → Settings → Generate access token. Stored encrypted.')}
                <Row label="Test event code (optional)" hint="Events Manager → Test events. While set, server events show there only — clear it when you go live.">
                  <Input value={c.meta.testEventCode} placeholder="TEST12345" onChange={(e) => set('meta.testEventCode', e.target.value.trim())} />
                </Row>
              </>
            )}
            {testButton('meta', !!c.meta.pixelId && s.meta && c.meta.serverSide)}
          </section>

          {/* TikTok */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">TikTok Pixel and Events API</h3>
              <Status on={c.tiktok.enabled} ready={!!c.tiktok.pixelId && (!c.tiktok.serverSide || s.tiktok)} />
            </div>
            <Toggle checked={c.tiktok.enabled} onChange={(v) => set('tiktok.enabled', v)} label="Use the TikTok Pixel" />
            <Row label="Pixel ID" hint="TikTok Ads Manager → Assets → Events → Web events.">
              <Input value={c.tiktok.pixelId} placeholder="C1234567890ABCDEFGHI" onChange={(e) => set('tiktok.pixelId', e.target.value.trim().toUpperCase())} />
            </Row>
            <Toggle checked={c.tiktok.serverSide} onChange={(v) => set('tiktok.serverSide', v)} label="Also send events from the server (Events API)" />
            {c.tiktok.serverSide && (
              <>
                {tokenField('tiktokAccessToken', s.tiktok, 'Events API access token', 'Your pixel → Settings → Generate access token. Stored encrypted.')}
                <Row label="Test event code (optional)">
                  <Input value={c.tiktok.testEventCode} placeholder="TEST12345" onChange={(e) => set('tiktok.testEventCode', e.target.value.trim())} />
                </Row>
              </>
            )}
            {testButton('tiktok', !!c.tiktok.pixelId && s.tiktok && c.tiktok.serverSide)}
          </section>

          {/* Loading and consent */}
          <section className="space-y-3">
            <h3 className="font-medium">Speed and consent</h3>
            <Row label="Load tags" hint="Later loading keeps pages fast on phones. Events that happen first are kept and sent once the tags load.">
              <select className={selectClass} value={c.loading} onChange={(e) => set('loading', e.target.value)}>
                <option value="idle">When the page is idle (recommended)</option>
                <option value="interaction">On the first tap, scroll or key press</option>
                <option value="immediate">Right away</option>
              </select>
            </Row>
            <Toggle checked={c.respectConsent} onChange={(v) => set('respectConsent', v)} label="Wait for the visitor’s consent" hint="Analytics (GA4, GTM) and marketing (Meta, TikTok) load only after the visitor agrees in the cookie banner (Settings → General)." />
            <Row label="Phone country code" hint="Completes local numbers (01712…) before hashing, e.g. 880 for Bangladesh.">
              <Input value={c.phoneCountryCode} placeholder="880" inputMode="numeric" onChange={(e) => set('phoneCountryCode', e.target.value.replace(/\D/g, ''))} />
            </Row>
          </section>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Site verification</CardTitle>
          <CardDescription>Paste the code or the whole &lt;meta&gt; tag each service gives you. It is added to every page’s head.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {VERIFICATION.map((v) => (
            <Row key={v.key} label={v.label} hint={<code>{`<meta name="${v.meta}" content="…">`}</code>}>
              <Input value={c.verification?.[v.key] ?? ''} onChange={(e) => set(`verification.${v.key}`, e.target.value)} />
            </Row>
          ))}
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">Verify with DNS instead (Search Console “Domain” property)</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>In Search Console, add a <b>Domain</b> property for your domain and copy the TXT record it shows (google-site-verification=…).</li>
              <li>At your DNS provider, add a <b>TXT</b> record on the root (<code>@</code>) with that value.</li>
              <li>Wait a few minutes, then press Verify in Search Console. Keep the record: removing it un-verifies the site.</li>
            </ol>
          </details>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>SEO defaults and schema</CardTitle>
          <CardDescription>Shop-wide defaults. Products, collections, pages and landing pages can override them below.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Row label="Title template" hint="%s is the page’s own title, e.g. “%s | Rong Bazar”. Leave empty to keep the theme’s titles.">
            <Input value={c.seo.titleTemplate} placeholder="%s | My shop" onChange={(e) => set('seo.titleTemplate', e.target.value)} />
          </Row>
          <Row label="Default meta description" hint="For pages that have none of their own.">
            <Textarea rows={2} value={c.seo.defaultDescription} onChange={(e) => set('seo.defaultDescription', e.target.value)} />
          </Row>
          <Row label="Default social image URL" hint="Shown when a page is shared and has no image (1200×630 works best).">
            <Input value={c.seo.defaultImage} placeholder="https://…" onChange={(e) => set('seo.defaultImage', e.target.value.trim())} />
          </Row>
          <Row label="X (Twitter) account">
            <Input value={c.seo.twitterSite} placeholder="@myshop" onChange={(e) => set('seo.twitterSite', e.target.value.trim())} />
          </Row>
          <h3 className="pt-2 font-medium">Business (Organization schema on the home page)</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Row label="Type">
              <select className={selectClass} value={c.seo.organization.type} onChange={(e) => set('seo.organization.type', e.target.value)}>
                {['Organization', 'LocalBusiness', 'Store', 'Restaurant', 'ProfessionalService'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Row>
            <Row label="Name">
              <Input value={c.seo.organization.name} placeholder="Shop name" onChange={(e) => set('seo.organization.name', e.target.value)} />
            </Row>
            <Row label="Logo URL">
              <Input value={c.seo.organization.logo} onChange={(e) => set('seo.organization.logo', e.target.value.trim())} />
            </Row>
            <Row label="Phone">
              <Input value={c.seo.organization.telephone} onChange={(e) => set('seo.organization.telephone', e.target.value)} />
            </Row>
            <Row label="Email">
              <Input value={c.seo.organization.email} onChange={(e) => set('seo.organization.email', e.target.value.trim())} />
            </Row>
            <Row label="Country (2 letters)">
              <Input value={c.seo.organization.country} maxLength={2} placeholder="BD" onChange={(e) => set('seo.organization.country', e.target.value.toUpperCase())} />
            </Row>
            <Row label="Street address">
              <Input value={c.seo.organization.streetAddress} onChange={(e) => set('seo.organization.streetAddress', e.target.value)} />
            </Row>
            <Row label="City">
              <Input value={c.seo.organization.locality} onChange={(e) => set('seo.organization.locality', e.target.value)} />
            </Row>
          </div>
          <Row label="Social profiles" hint="One URL per line (Facebook page, Instagram, YouTube…).">
            <Textarea
              rows={3}
              value={(c.seo.organization.sameAs ?? []).join('\n')}
              onChange={(e) => set('seo.organization.sameAs', e.target.value.split('\n').map((l) => l.trim()).filter(Boolean))}
            />
          </Row>
          <Toggle checked={c.seo.faq} onChange={(v) => set('seo.faq', v)} label="Mark up FAQ sections (FAQPage)" hint="From the questions the page shows. Google no longer shows FAQ results for most sites; other search and AI engines still read it." />
          <Toggle checked={c.seo.searchAction} onChange={(v) => set('seo.searchAction', v)} label="Add a site search action (WebSite SearchAction)" hint="Google retired the sitelinks search box in 2024; leave off unless another engine needs it." />
          <JsonLdField label="Custom JSON-LD on every page" value={c.seo.customJsonLd} onChange={(v) => set('seo.customJsonLd', v)} />
        </CardContent>
      </Card>

      {dirty && (
        <div className="sticky bottom-4 z-10 flex justify-end gap-2 rounded-lg border bg-background/95 p-3 shadow-lg">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setConfig(structuredClone(settings.config as Config))
              setSecrets({ metaAccessToken: '', ga4ApiSecret: '', tiktokAccessToken: '' })
              setDirty(false)
            }}
          >
            Discard
          </Button>
          <Button type="button" onClick={() => onSave()} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save marketing settings'}
          </Button>
        </div>
      )}
    </>
  )
}

function JsonLdField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const validate = useMutation(orpc.admin.marketing.settings.validateJsonLd.mutationOptions())
  const [result, setResult] = useState<{ ok: boolean; error: string | null } | null>(null)
  return (
    <Row label={label} hint="One object or an array, each with @type. Must describe what the page shows.">
      <Textarea
        rows={5}
        className="font-mono text-xs"
        spellCheck={false}
        value={value}
        placeholder={'{ "@type": "Event", "name": "…" }'}
        onChange={(e) => {
          setResult(null)
          onChange(e.target.value)
        }}
      />
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={async () => setResult(await validate.mutateAsync({ source: value }))}>
          Validate
        </Button>
        {result && (result.ok ? <Badge>Valid JSON-LD</Badge> : <span className="text-xs text-destructive">{result.error}</span>)}
      </div>
    </Row>
  )
}

// ── custom code ───────────────────────────────────────────────────────────────────────────────────────────────────

const LOCATIONS = { head: 'Head', body_start: 'Body start', body_end: 'Body end' } as const
const emptySnippet = { name: '', location: 'head' as Snippet['location'], code: '', enabled: true, pages: [] as string[], consent: 'none' as Snippet['consent'] }

function SnippetsCard() {
  const queryClient = useQueryClient()
  const list = useQuery(orpc.admin.marketing.snippets.list.queryOptions())
  const reorder = useMutation(orpc.admin.marketing.snippets.reorder.mutationOptions())
  const update = useMutation(orpc.admin.marketing.snippets.update.mutationOptions())
  const [editing, setEditing] = useState<Snippet | 'new' | null>(null)
  const [preview, setPreview] = useState<{ head: string; bodyStart: string; bodyEnd: string } | null>(null)
  const previewMutation = useMutation(orpc.admin.marketing.settings.preview.mutationOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.marketing.snippets.key() })

  const move = async (index: number, by: number) => {
    const items = [...(list.data ?? [])]
    const [item] = items.splice(index, 1)
    items.splice(index + by, 0, item!)
    await reorder.mutateAsync({ ids: items.map((i) => i.id) })
    await refresh()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom code</CardTitle>
        <CardDescription>
          Code added to the head or body of your pages: chat widgets, other pixels, verification files that need a script.
          It runs on your storefront as written, so only add code from services you trust.
        </CardDescription>
        <CardAction>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing('new')}>
            <PlusIcon /> Add code
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {list.isPending && <Skeleton className="h-16 w-full" />}
        {list.data?.length === 0 && <p className="text-sm text-muted-foreground">No custom code yet.</p>}
        {list.data?.map((s, i) => (
          <div key={s.id} className="flex items-center gap-3 rounded-md border p-3 text-sm">
            <div className="flex flex-col">
              <Button type="button" variant="ghost" size="icon" className="size-6" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                <ArrowUpIcon />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-6" disabled={i === list.data.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                <ArrowDownIcon />
              </Button>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{s.name}</span>
                <Badge variant="secondary">{LOCATIONS[s.location]}</Badge>
                {s.consent !== 'none' && <Badge variant="outline">needs {s.consent} consent</Badge>}
                {s.pages.length > 0 && <Badge variant="outline">{s.pages.length} page rule(s)</Badge>}
              </div>
              <div className="truncate font-mono text-xs text-muted-foreground">{s.code.slice(0, 120)}</div>
            </div>
            <Toggle
              checked={s.enabled}
              label={s.enabled ? 'On' : 'Off'}
              onChange={async (enabled) => {
                try {
                  await update.mutateAsync({ id: s.id, enabled })
                  await refresh()
                } catch (error) {
                  toast.error(errorText(error))
                }
              }}
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(s)}>
              Edit
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                setPreview(await previewMutation.mutateAsync({ path: '/' }))
              } catch (error) {
                toast.error(errorText(error))
              }
            }}
          >
            Preview home page output
          </Button>
          {preview && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setPreview(null)}>
              Hide
            </Button>
          )}
        </div>
        {preview && (
          <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
            {`<!-- head -->\n${preview.head}\n\n<!-- body start -->\n${preview.bodyStart}\n\n<!-- body end -->\n${preview.bodyEnd}`}
          </pre>
        )}
        {editing && <SnippetEditor snippet={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      </CardContent>
    </Card>
  )
}

function SnippetEditor({ snippet, onClose, onSaved }: { snippet: Snippet | null; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [form, setForm] = useState(() => (snippet ? { name: snippet.name, location: snippet.location, code: snippet.code, enabled: snippet.enabled, pages: snippet.pages, consent: snippet.consent } : emptySnippet))
  const create = useMutation(orpc.admin.marketing.snippets.create.mutationOptions())
  const update = useMutation(orpc.admin.marketing.snippets.update.mutationOptions())
  const remove = useMutation(orpc.admin.marketing.snippets.remove.mutationOptions())
  const busy = create.isPending || update.isPending || remove.isPending

  async function onSave() {
    try {
      if (snippet) await update.mutateAsync({ id: snippet.id, ...form })
      else await create.mutateAsync(form)
      await onSaved()
      toast.success('Code saved')
      onClose()
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  return (
    <div className="space-y-4 rounded-md border bg-muted/30 p-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Row label="Name">
          <Input value={form.name} placeholder="Chat widget" onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Row>
        <Row label="Where">
          <select className={selectClass} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value as Snippet['location'] })}>
            {Object.entries(LOCATIONS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Runs">
          <select className={selectClass} value={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.value as Snippet['consent'] })}>
            <option value="none">Always</option>
            <option value="analytics">After analytics consent</option>
            <option value="marketing">After marketing consent</option>
          </select>
        </Row>
      </div>
      <Row label="Code" hint="HTML: <script>, <meta>, <link>, <noscript>, <style>… Up to 64 KB.">
        <Textarea rows={8} className="font-mono text-xs" spellCheck={false} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
      </Row>
      <Row label="Only on these pages (optional)" hint="One path per line; * matches the rest, e.g. /products/* or /pages/offer. Empty: every page.">
        <Textarea rows={2} className="font-mono text-xs" value={form.pages.join('\n')} onChange={(e) => setForm({ ...form, pages: e.target.value.split('\n').map((l) => l.trim()).filter(Boolean) })} />
      </Row>
      <Toggle checked={form.enabled} onChange={(enabled) => setForm({ ...form, enabled })} label="Enabled" />
      <div className="flex justify-between gap-2">
        {snippet ? (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            disabled={busy}
            onClick={async () => {
              await remove.mutateAsync({ id: snippet.id })
              await onSaved()
              onClose()
            }}
          >
            <Trash2Icon /> Delete
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={onSave} disabled={busy || !form.name.trim()}>
            Save
          </Button>
        </div>
      </div>
    </div>
  )
}

// ── SEO overrides ─────────────────────────────────────────────────────────────────────────────────────────────────

type SeoRow = {
  id?: string
  target: 'product' | 'collection' | 'page' | 'landing' | 'path'
  key: string
  title: string
  description: string
  canonical: string
  noindex: boolean
  nofollow: boolean
  socialTitle: string
  socialDescription: string
  socialImage: string
  jsonLd: string
  focusKeyword: string
  hreflang: { lang: string; url: string }[]
  check?: { score: number; checks: { id: string; label: string; ok: boolean; hint: string }[] }
}
const TARGETS = { product: 'Product (handle)', collection: 'Collection (handle)', page: 'Page (handle)', landing: 'Landing page (handle)', path: 'Any path (/…)' } as const
const emptySeo: SeoRow = { target: 'product', key: '', title: '', description: '', canonical: '', noindex: false, nofollow: false, socialTitle: '', socialDescription: '', socialImage: '', jsonLd: '', focusKeyword: '', hreflang: [] }

function scoreBadge(score: number) {
  return <Badge variant={score >= 80 ? 'default' : score >= 50 ? 'secondary' : 'destructive'}>{score}/100</Badge>
}

function SeoCard() {
  const queryClient = useQueryClient()
  const list = useQuery(orpc.admin.marketing.seo.list.queryOptions())
  const [editing, setEditing] = useState<SeoRow | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.marketing.seo.key() })
  const rows = (list.data ?? []) as SeoRow[]
  return (
    <Card>
      <CardHeader>
        <CardTitle>SEO for products, collections and pages</CardTitle>
        <CardDescription>Title, description, canonical, indexing, social preview and extra schema for one page. The checklist scores each one.</CardDescription>
        <CardAction>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing({ ...emptySeo })}>
            <PlusIcon /> Add
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {list.isPending && <Skeleton className="h-16 w-full" />}
        {rows.length === 0 && !list.isPending && <p className="text-sm text-muted-foreground">No page overrides yet. Pages use the shop defaults above.</p>}
        {rows.map((r) => (
          <button key={r.id} type="button" className="flex w-full items-center gap-3 rounded-md border p-3 text-left text-sm hover:bg-muted/50" onClick={() => setEditing({ ...emptySeo, ...nullsToEmpty(r) })}>
            <Badge variant="secondary">{r.target}</Badge>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{r.key}</span>
            {r.noindex && <Badge variant="outline">noindex</Badge>}
            {r.check && scoreBadge(r.check.score)}
          </button>
        ))}
        {editing && <SeoEditor row={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      </CardContent>
    </Card>
  )
}

function nullsToEmpty(row: SeoRow): SeoRow {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? '' : v])) as SeoRow
}

function SeoEditor({ row, onClose, onSaved }: { row: SeoRow; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [form, setForm] = useState<SeoRow>(row)
  const save = useMutation(orpc.admin.marketing.seo.save.mutationOptions())
  const remove = useMutation(orpc.admin.marketing.seo.remove.mutationOptions())
  const check = useMutation(orpc.admin.marketing.seo.check.mutationOptions())
  const [score, setScore] = useState(row.check)
  const set = <K extends keyof SeoRow>(k: K, v: SeoRow[K]) => setForm((f) => ({ ...f, [k]: v }))

  // Live checklist, a moment after typing stops
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        setScore(
          await check.mutateAsync({
            title: form.title,
            description: form.description,
            focusKeyword: form.focusKeyword,
            slug: form.target === 'path' ? '' : form.key,
            canonical: form.canonical,
            noindex: form.noindex,
            socialImage: form.socialImage,
          }),
        )
      } catch {
        // the score is a hint; saving still works
      }
    }, 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.title, form.description, form.focusKeyword, form.key, form.canonical, form.noindex, form.socialImage])

  async function onSave() {
    try {
      const { id: _id, check: _c, ...input } = form
      await save.mutateAsync(input)
      await onSaved()
      toast.success('SEO saved')
      onClose()
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  return (
    <div className="space-y-4 rounded-md border bg-muted/30 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Row label="Applies to">
          <select className={selectClass} value={form.target} onChange={(e) => set('target', e.target.value as SeoRow['target'])}>
            {Object.entries(TARGETS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Row>
        <Row label={form.target === 'path' ? 'Path' : 'Handle (slug)'}>
          <Input value={form.key} placeholder={form.target === 'path' ? '/pages/eid-offer' : 'red-cotton-saree'} onChange={(e) => set('key', e.target.value.trim())} />
        </Row>
      </div>
      <Row label="Title" hint={`${form.title.length} characters — 30 to 60 fit in search results.`}>
        <Input value={form.title} onChange={(e) => set('title', e.target.value)} />
      </Row>
      <Row label="Meta description" hint={`${form.description.length} characters — 70 to 160 work best.`}>
        <Textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} />
      </Row>
      <div className="grid gap-4 sm:grid-cols-2">
        <Row label="Focus keyword">
          <Input value={form.focusKeyword} onChange={(e) => set('focusKeyword', e.target.value)} />
        </Row>
        <Row label="Canonical URL (optional)">
          <Input value={form.canonical} placeholder="https://…" onChange={(e) => set('canonical', e.target.value.trim())} />
        </Row>
      </div>
      <div className="flex flex-wrap gap-6">
        <Toggle checked={form.noindex} onChange={(v) => set('noindex', v)} label="Hide from search (noindex)" />
        <Toggle checked={form.nofollow} onChange={(v) => set('nofollow', v)} label="Don’t follow links (nofollow)" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Row label="Social title (OG / X)">
          <Input value={form.socialTitle} onChange={(e) => set('socialTitle', e.target.value)} />
        </Row>
        <Row label="Social image URL">
          <Input value={form.socialImage} placeholder="https://…" onChange={(e) => set('socialImage', e.target.value.trim())} />
        </Row>
      </div>
      <Row label="Social description">
        <Textarea rows={2} value={form.socialDescription} onChange={(e) => set('socialDescription', e.target.value)} />
      </Row>
      <Row label="Other languages (hreflang)" hint="One per line: language code, a space, then the URL. e.g. “bn https://example.com/bn/…”, “x-default https://…”.">
        <Textarea
          rows={2}
          className="font-mono text-xs"
          value={form.hreflang.map((h) => `${h.lang} ${h.url}`).join('\n')}
          onChange={(e) =>
            set(
              'hreflang',
              e.target.value
                .split('\n')
                .map((l) => l.trim().split(/\s+/))
                .filter((p) => p.length === 2)
                .map(([lang, url]) => ({ lang: lang!, url: url! })),
            )
          }
        />
      </Row>
      <JsonLdField label="Extra JSON-LD for this page" value={form.jsonLd} onChange={(v) => set('jsonLd', v)} />
      {score && (
        <div className="space-y-2 rounded-md border bg-background p-3">
          <div className="flex items-center gap-2 text-sm font-medium">SEO checklist {scoreBadge(score.score)}</div>
          <ul className="space-y-1 text-xs">
            {score.checks.map((c) => (
              <li key={c.id} className={c.ok ? 'text-muted-foreground' : ''}>
                {c.ok ? '✓' : '✗'} {c.label}
                {!c.ok && c.hint && <span className="text-muted-foreground"> — {c.hint}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex justify-between gap-2">
        {row.id ? (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            onClick={async () => {
              await remove.mutateAsync({ id: row.id! })
              await onSaved()
              onClose()
            }}
          >
            <Trash2Icon /> Delete
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={onSave} disabled={save.isPending || !form.key}>
            Save
          </Button>
        </div>
      </div>
    </div>
  )
}

// ── redirects ─────────────────────────────────────────────────────────────────────────────────────────────────────

function RedirectsCard() {
  const queryClient = useQueryClient()
  const list = useQuery(orpc.admin.marketing.redirects.list.queryOptions())
  const create = useMutation(orpc.admin.marketing.redirects.create.mutationOptions())
  const remove = useMutation(orpc.admin.marketing.redirects.remove.mutationOptions())
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [status, setStatus] = useState<301 | 302>(301)
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.marketing.redirects.key() })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Redirects</CardTitle>
        <CardDescription>Send an old or mistyped address to a new one. Used only where the page would otherwise be “not found”.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]"
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await create.mutateAsync({ fromPath: from, toUrl: to, status })
              setFrom('')
              setTo('')
              await refresh()
              toast.success('Redirect added')
            } catch (error) {
              toast.error(errorText(error))
            }
          }}
        >
          <Input aria-label="From path" placeholder="/old-page" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input aria-label="To" placeholder="/products/new or https://…" value={to} onChange={(e) => setTo(e.target.value)} />
          <select aria-label="Type" className={selectClass} value={status} onChange={(e) => setStatus(Number(e.target.value) as 301 | 302)}>
            <option value={301}>301 permanent</option>
            <option value={302}>302 temporary</option>
          </select>
          <Button type="submit" variant="outline" disabled={!from || !to || create.isPending}>
            Add
          </Button>
        </form>
        {list.data?.map((r) => (
          <div key={r.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">
              {r.fromPath} → {r.toUrl}
            </span>
            <Badge variant="outline">{r.status}</Badge>
            <span className="text-xs text-muted-foreground">{r.hits} hits</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Delete redirect"
              onClick={async () => {
                await remove.mutateAsync({ id: r.id })
                await refresh()
              }}
            >
              <Trash2Icon />
            </Button>
          </div>
        ))}
        {list.data?.length === 0 && <p className="text-sm text-muted-foreground">No redirects yet.</p>}
      </CardContent>
    </Card>
  )
}

// ── server events log ─────────────────────────────────────────────────────────────────────────────────────────────

function EventsCard() {
  const events = useQuery({ ...orpc.admin.marketing.settings.events.queryOptions(), refetchInterval: 15_000 })
  const variant = (s: string) => (s === 'succeeded' ? 'default' : s === 'failed' ? 'destructive' : s === 'pending' ? 'secondary' : 'outline')
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server events</CardTitle>
        <CardDescription>The last 50 events sent from the server to Meta, TikTok and GA4. Failed sends are retried for about 10 hours.</CardDescription>
      </CardHeader>
      <CardContent>
        {events.isPending && <Skeleton className="h-16 w-full" />}
        {events.data?.length === 0 && <p className="text-sm text-muted-foreground">No server events yet.</p>}
        <div className="space-y-1">
          {events.data?.map((e) => (
            <div key={e.id} className="flex flex-wrap items-center gap-2 border-b py-1.5 text-xs last:border-0">
              <Badge variant="secondary">{e.platform}</Badge>
              <span className="font-medium">{e.eventName}</span>
              {e.test && <Badge variant="outline">test</Badge>}
              <Badge variant={variant(e.status)}>{e.status}</Badge>
              {e.attempts > 1 && <span className="text-muted-foreground">{e.attempts} tries</span>}
              <span className="ml-auto text-muted-foreground">{formatDateTime(e.createdAt)}</span>
              {e.lastError && <span className="w-full truncate text-destructive">{e.lastError}</span>}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
