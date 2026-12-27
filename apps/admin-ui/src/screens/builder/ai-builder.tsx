// The AI site builder, Lovable/ChatGPT style: a chat on the left (on a phone, a Chat / Preview switch) where the customer
// describes the business in Bangla or English, attaches a logo or photos and asks for changes; the live storefront
// preview on the right (desktop or phone width). Answers stream in with their progress steps. Undo, version history and
// Publish sit in the top bar with the AI credits left today. Server side: modules/softochain/src/builder.ts.
import { useEffect, useReducer, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  GlobeIcon,
  HistoryIcon,
  ImageIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MonitorIcon,
  MoonIcon,
  SunIcon,
  CopyIcon,
  CreditCardIcon,
  PaperclipIcon,
  RocketIcon,
  SmartphoneIcon,
  SparklesIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { useTheme } from 'next-themes'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { IMAGE_ACCEPT, useImageUpload } from '@/components/admin/image-picker'
import { client } from '@/lib/orpc'
import { PreviewFrame, type PreviewInlineEdit } from '@/screens/online-store/themes/[id]/preview-frame'
import type { ThemePreviewLabel } from '@shopnex/storefront-sdk/theme-preview'
import {
  STARTERS,
  STEPS,
  STEP_LABEL,
  initialState,
  interrupted,
  jobRunning,
  promptBuildFinished,
  published,
  reduce,
  startFromPrompt,
  remaining,
  restored,
  send,
  versions,
  type BuilderEvent,
  type ChatState,
  type Message,
  type Turn,
} from './chat-model'

export type BuilderStateData = Parameters<typeof initialState>[0] & {
  prompt?: string | null
  managed: boolean
  shopName: string
  language: 'bn' | 'en'
  storefrontUrl: string | null
  sections?: ThemePreviewLabel[]
  site: {
    status: 'trial' | 'active' | 'suspended' | 'expired' | 'deleted'
    plan: string | null
    published: boolean
    previewUrl: string | null
    previewReady: boolean
    previewEndsAt: string | null
    daysLeft: number | null
    expiringSoon: boolean
    checkoutUrl: string
  }
}

type Action =
  | { kind: 'event'; event: BuilderEvent }
  | { kind: 'send'; text: string; attachments: string[] }
  | { kind: 'interrupted'; message: string }
  | { kind: 'restored'; turn: Turn }
  | { kind: 'published' }
  | { kind: 'promptDone'; status: string; themeCopyId: string | null; credits: ChatState['credits']; lang: 'bn' | 'en' }

function reducer(state: ChatState, action: Action): ChatState {
  switch (action.kind) {
    case 'event':
      return reduce(state, action.event)
    case 'send':
      return send(state, action.text, action.attachments)
    case 'interrupted':
      return interrupted(state, action.message)
    case 'restored':
      return restored(state, action.turn)
    case 'published':
      return published(state)
    case 'promptDone':
      return promptBuildFinished(state, action, action.lang)
  }
}

type Attached = { url: string; kind: 'logo' | 'image'; name: string }

const T = {
  en: {
    hello: 'What should we build?',
    helloSub: 'Describe your business in Bangla or English. I will design the site, write the text and set it up. Then ask for any change.',
    placeholder: 'Describe your business, or ask for a change…',
    placeholderEdit: 'Ask for a change, like "make the header green"…',
    attachLogo: 'Logo',
    attachImage: 'Photo',
    send: 'Send',
    chat: 'Chat',
    preview: 'Preview',
    undo: 'Undo',
    history: 'Versions',
    publish: 'Publish',
    published: 'Published',
    open: 'Open site',
    previewBadge: 'Preview',
    daysLeft: (n: number) => (n <= 0 ? 'ends today' : n === 1 ? '1 day left' : `${n} days left`),
    previewNote: 'Anyone with the link can see this preview. It is not indexed by search engines.',
    expiredNote: 'This preview has ended. Subscribe to bring it back and publish it.',
    soon: 'Your preview ends soon. Subscribe to keep it and publish.',
    copyLink: 'Copy link',
    copied: 'Link copied',
    subscribe: 'Subscribe',
    planTitle: 'Choose a plan to publish',
    planBody: 'Publishing needs an active plan. Pick a plan and pay at checkout: your site goes live as soon as the payment is confirmed, and your preview time is extended. Until then the site stays a preview.',
    planGo: 'Choose plan and pay',
    preparing: 'Getting your preview ready…',
    theme: 'Switch light / dark',
    domain: 'Domain',
    domainTitle: 'Your domain',
    domainOwn: 'I already have a domain',
    domainBuy: 'Buy from SoftoChain',
    domainBuyNote: 'Pick and pay for a domain at billing. SoftoChain connects it to your site for you.',
    domainBuyGo: 'Search and buy a domain',
    domainInput: 'example.com',
    domainConnect: 'Connect',
    domainCheck: 'Check DNS now',
    domainDns: 'At your domain provider, add these DNS records. It can take a few minutes up to a day to be found.',
    domainPending: 'Waiting for DNS',
    domainLive: 'Connected',
    domainRemove: 'Remove',
    domainNeedsPlan: 'Subscribe to a plan first. A domain connects only after payment.',
    domainRecords: 'Type · Name · Value',
    left: (n: number | null, kind: 'build' | 'edit') => (n === null ? 'Unlimited AI' : `${n} AI ${kind === 'build' ? 'builds' : 'edits'} left today`),
    empty: 'Your site will appear here as soon as you send the first message.',
    noVersions: 'No versions yet. Each AI change becomes a version you can go back to.',
    restore: 'Restore',
    broke: 'The connection dropped. Your site may still have been updated; reload to see the latest.',
    unavailable: 'The AI builder is available for sites hosted by SoftoChain.',
  },
  bn: {
    hello: 'কী বানাবো আজ?',
    helloSub: 'বাংলা বা ইংরেজিতে আপনার ব্যবসার কথা লিখুন। আমি ডিজাইন, লেখা আর সেটআপ করে দেবো। তারপর যা বদলাতে চান বলুন।',
    placeholder: 'আপনার ব্যবসার কথা লিখুন, অথবা কোনো পরিবর্তন চান…',
    placeholderEdit: 'পরিবর্তন লিখুন, যেমন "হেডার সবুজ করো"…',
    attachLogo: 'লোগো',
    attachImage: 'ছবি',
    send: 'পাঠান',
    chat: 'চ্যাট',
    preview: 'প্রিভিউ',
    undo: 'আগের অবস্থা',
    history: 'ভার্সন',
    publish: 'Publish',
    published: 'লাইভ হয়েছে',
    open: 'সাইট দেখুন',
    previewBadge: 'প্রিভিউ',
    daysLeft: (n: number) => (n <= 0 ? 'আজই শেষ' : `আর ${n} দিন বাকি`),
    previewNote: 'লিংক থাকলে যে কেউ এই প্রিভিউ দেখতে পারবে। সার্চ ইঞ্জিনে এটা আসবে না।',
    expiredNote: 'এই প্রিভিউয়ের সময় শেষ। সাবস্ক্রাইব করলে ফিরে আসবে এবং পাবলিশ করা যাবে।',
    soon: 'প্রিভিউয়ের সময় প্রায় শেষ। রাখতে ও পাবলিশ করতে সাবস্ক্রাইব করুন।',
    copyLink: 'লিংক কপি',
    copied: 'লিংক কপি হয়েছে',
    subscribe: 'সাবস্ক্রাইব',
    planTitle: 'পাবলিশ করতে একটি প্ল্যান বেছে নিন',
    planBody: 'পাবলিশ করতে চালু প্ল্যান লাগে। প্ল্যান বেছে চেকআউটে পেমেন্ট করুন: পেমেন্ট নিশ্চিত হলেই সাইট লাইভ হবে এবং প্রিভিউয়ের সময় বাড়বে। তার আগে সাইট প্রিভিউ হিসেবেই থাকবে।',
    planGo: 'প্ল্যান বেছে পেমেন্ট করুন',
    preparing: 'আপনার প্রিভিউ তৈরি হচ্ছে…',
    theme: 'লাইট / ডার্ক বদলান',
    domain: 'ডোমেইন',
    domainTitle: 'আপনার ডোমেইন',
    domainOwn: 'আমার ডোমেইন আছে',
    domainBuy: 'SoftoChain থেকে কিনুন',
    domainBuyNote: 'বিলিং-এ ডোমেইন বেছে পেমেন্ট করুন। SoftoChain আপনার সাইটে সংযোগ করে দেবে।',
    domainBuyGo: 'ডোমেইন খুঁজুন ও কিনুন',
    domainInput: 'example.com',
    domainConnect: 'সংযোগ করুন',
    domainCheck: 'এখন DNS দেখুন',
    domainDns: 'আপনার ডোমেইন প্রোভাইডারে এই DNS রেকর্ডগুলো যোগ করুন। ধরা পড়তে কয়েক মিনিট থেকে এক দিন লাগতে পারে।',
    domainPending: 'DNS-এর অপেক্ষায়',
    domainLive: 'সংযুক্ত',
    domainRemove: 'সরান',
    domainNeedsPlan: 'আগে একটি প্ল্যান নিন। পেমেন্টের পরেই ডোমেইন সংযুক্ত হয়।',
    domainRecords: 'ধরন · নাম · মান',
    left: (n: number | null, kind: 'build' | 'edit') => (n === null ? 'আনলিমিটেড AI' : `আজ ${n}টি AI ${kind === 'build' ? 'বিল্ড' : 'এডিট'} বাকি`),
    empty: 'প্রথম মেসেজ পাঠালেই আপনার সাইট এখানে দেখা যাবে।',
    noVersions: 'এখনো কোনো ভার্সন নেই। প্রতিটি AI পরিবর্তন একটি ভার্সন হয়, যেটায় ফিরে যাওয়া যায়।',
    restore: 'ফিরিয়ে আনুন',
    broke: 'সংযোগ বিচ্ছিন্ন হয়েছে। সাইট হয়তো আপডেট হয়েছে; রিলোড করে দেখুন।',
    unavailable: 'AI বিল্ডার SoftoChain-এ হোস্ট করা সাইটের জন্য।',
  },
} as const

type SelectedTarget = { sectionId: string; blockId?: string; label: string }

function dashboardUrlOf(checkoutUrl: string): string {
  try {
    const origin = new URL(checkoutUrl).origin.replace('://billing.', '://')
    return `${origin}/client/sites`
  } catch {
    return 'https://softochain.com/client/sites'
  }
}

function fallbackSectionLabel(sectionId: string): string {
  const clean = sectionId.replace(/^lib-/, '').replace(/[-_]+/g, ' ').trim()
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Section'
}

export function AiBuilder({ initial }: { initial: BuilderStateData }) {
  // Default builder UI to English; Bangla strings stay intact in T.bn for later re-enable.
  const lang = 'en' as 'bn' | 'en'
  const t = T[lang]
  const dashboardUrl = dashboardUrlOf(initial.site.checkoutUrl)
  const [sections, setSections] = useState<ThemePreviewLabel[]>(initial.sections ?? [])
  const [selectedTarget, setSelectedTarget] = useState<SelectedTarget | null>(null)
  const [state, dispatch] = useReducer(reducer, initial, (i) => startFromPrompt(initialState(i), i.prompt ?? null, i.build?.status))
  // Opened right after the public page made the site: follow the first build until it finishes, then show it
  useEffect(() => {
    if (!jobRunning(initial.build?.status) || state.messages.length > 2) return
    let stopped = false
    const tick = async () => {
      while (!stopped) {
        await new Promise((r) => setTimeout(r, 3000))
        if (stopped) return
        try {
          const s = await client.admin.builder.state()
          if (!jobRunning(s.build?.status)) {
            if (Array.isArray(s.sections)) setSections(s.sections)
            dispatch({ kind: 'promptDone', status: s.build?.status ?? 'failed', themeCopyId: s.themeCopyId, credits: s.credits as ChatState['credits'], lang })
            return
          }
        } catch {
          /* try again on the next tick */
        }
      }
    }
    void tick()
    return () => {
      stopped = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the build the page was opened with
  }, [])
  const [draft, setDraft] = useState('')
  const [attached, setAttached] = useState<Attached[]>([])
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [tab, setTab] = useState<'chat' | 'preview'>('chat')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [site, setSite] = useState(initial.site)
  const { resolvedTheme, setTheme } = useTheme()
  const [publishing, setPublishing] = useState(false)
  const [domainOpen, setDomainOpen] = useState(false)
  const [dom, setDom] = useState<Awaited<ReturnType<typeof client.admin.builder.domain.get>> | null>(null)
  const [domInput, setDomInput] = useState('')
  const [domBusy, setDomBusy] = useState(false)
  async function domainReload() {
    try {
      setDom(await client.admin.builder.domain.get())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed')
    }
  }
  async function domainDo(run: () => Promise<unknown>) {
    setDomBusy(true)
    try {
      await run()
      await domainReload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed')
    } finally {
      setDomBusy(false)
    }
  }
  const domainConnect = () => domainDo(async () => { await client.admin.builder.domain.connect({ domain: domInput }); setDomInput('') })
  const domainCheck = () => domainDo(() => client.admin.builder.domain.check({ domain: dom!.domain!.domain }))
  const domainRemove = () => domainDo(() => client.admin.builder.domain.remove({ domain: dom!.domain!.domain }))
  const abort = useRef<AbortController | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const { upload, uploading } = useImageUpload()
  const credit = remaining(state.credits, state.built)
  const outOfCredits = credit.left === 0

  // Keep the newest message in view while an answer streams in
  const lastText = state.messages.at(-1)?.text
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' })
  }, [state.messages.length, lastText])
  useEffect(() => () => abort.current?.abort(), [])

  async function refreshSections() {
    try {
      const out = await client.admin.builder.sections()
      if (Array.isArray(out.sections)) setSections(out.sections)
    } catch {
      /* keep previous labels */
    }
  }

  function labelForSection(sectionId: string): string {
    return sections.find((s) => s.id === sectionId)?.name ?? fallbackSectionLabel(sectionId)
  }

  function pickSection(sectionId: string, blockId?: string) {
    setSelectedTarget({ sectionId, ...(blockId && { blockId }), label: labelForSection(sectionId) })
    if (window.matchMedia('(max-width: 1023px)').matches) setTab('chat')
    requestAnimationFrame(() => input.current?.focus())
  }

  async function handleInlineEdit(edit: PreviewInlineEdit) {
    try {
      const out = await client.admin.builder.inlineEdit(edit)
      if (out.matched && out.ok) {
        dispatch({ kind: 'restored', turn: out.turn as Turn })
        toast.success('Saved')
        void refreshSections()
      } else {
        pickSection(edit.sectionId, edit.blockId)
        toast.info('Double-click edit unavailable for this text — ask AI in chat instead.')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Save failed')
    }
  }

  async function submit(text: string) {
    const message = text.trim()
    if (!message || state.busy) return
    const files = attached
    const target = selectedTarget
    setDraft('')
    setAttached([])
    setSelectedTarget(null)
    dispatch({ kind: 'send', text: target ? `@${target.label} ${message}` : message, attachments: files.map((f) => f.url) })
    const controller = new AbortController()
    abort.current = controller
    try {
      const stream = await client.admin.builder.chat(
        {
          message,
          ...(files.length && { attachments: files.map(({ url, kind }) => ({ url, kind })) }),
          ...(target && { target: { sectionId: target.sectionId, ...(target.blockId && { blockId: target.blockId }) } }),
        },
        { signal: controller.signal },
      )
      for await (const event of stream as AsyncIterable<BuilderEvent>) {
        dispatch({ kind: 'event', event })
        // On a phone, show the result once the site changed
        if (event.type === 'done') {
          void refreshSections()
          if (window.matchMedia('(max-width: 1023px)').matches) setTab('preview')
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return
      dispatch({ kind: 'interrupted', message: error instanceof Error && error.message ? `${t.broke} (${error.message})` : t.broke })
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void submit(draft)
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit(draft)
    }
  }

  async function attach(kind: 'logo' | 'image', file: File | undefined) {
    const saved = await upload(file)
    if (saved && file) setAttached((a) => [...a.filter((x) => kind !== 'logo' || x.kind !== 'logo'), { url: saved.url, kind, name: file.name }].slice(0, 4))
  }

  async function undo() {
    try {
      const { turn } = await client.admin.builder.undo()
      if (turn) {
        dispatch({ kind: 'restored', turn: turn as Turn })
        void refreshSections()
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Undo failed')
    }
  }
  async function restore(turnId: string) {
    try {
      const turn = await client.admin.builder.restore({ turnId, which: 'after' })
      dispatch({ kind: 'restored', turn: turn as Turn })
      void refreshSections()
      setHistoryOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Restore failed')
    }
  }
  async function publish() {
    setPublishing(true)
    try {
      const out = await client.admin.builder.publish()
      if (out.published) {
        dispatch({ kind: 'published' })
        toast.success(t.published)
      } else if (out.reason === 'subscription_required') {
        if (out.checkoutUrl) setSite((s) => ({ ...s, checkoutUrl: out.checkoutUrl! }))
        setPlanOpen(true)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Publish failed')
    } finally {
      setPublishing(false)
    }
  }

  if (!initial.managed) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-24 text-center">
        <SparklesIcon className="size-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{t.unavailable}</p>
        <Button render={<Link to="/admin" />} variant="outline">
          <ArrowLeftIcon /> Admin
        </Button>
      </div>
    )
  }

  const canUndo = !state.busy && state.messages.some((m) => m.role === 'assistant' && m.canRestore)
  const history = versions(state.messages)

  return (
    <div data-name="ai-builder" className="flex h-dvh min-h-0 w-full flex-col overflow-x-clip bg-background">
      {/* Top bar */}
      <header data-name="builder-bar" className="flex w-full min-w-0 shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={<a href={dashboardUrl} />}
          className="shrink-0"
          data-testid="back-to-dashboard"
          aria-label="Back to Dashboard"
        >
          <ArrowLeftIcon />
          <span className="hidden sm:inline 2xl:hidden">Dashboard</span>
          <span className="hidden 2xl:inline">Back to Dashboard</span>
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
            <SparklesIcon className="size-4" />
          </span>
          <div className="min-w-0 leading-tight">
            <p className="truncate text-sm font-semibold tracking-tight">{initial.shopName}</p>
            <p data-testid="credits" className={cn('truncate text-xs leading-tight', outOfCredits ? 'text-destructive' : 'text-muted-foreground')}>
              {t.left(credit.left, credit.kind)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="mr-1 hidden items-center rounded-lg border p-0.5 lg:flex" role="group" aria-label="Preview size">
            <Button size="icon-sm" variant={device === 'desktop' ? 'secondary' : 'ghost'} aria-pressed={device === 'desktop'} aria-label="Desktop preview" onClick={() => setDevice('desktop')}>
              <MonitorIcon />
            </Button>
            <Button size="icon-sm" variant={device === 'mobile' ? 'secondary' : 'ghost'} aria-pressed={device === 'mobile'} aria-label="Mobile preview" onClick={() => setDevice('mobile')}>
              <SmartphoneIcon />
            </Button>
          </div>
          <Button size="sm" variant="ghost" disabled={!canUndo} onClick={() => void undo()} aria-label={t.undo}>
            <Undo2Icon />
            <span className="hidden lg:inline">{t.undo}</span>
          </Button>
          <Button size="sm" variant="ghost" data-testid="domain-button" onClick={() => { setDomainOpen(true); void domainReload() }} aria-label={t.domain}>
            <GlobeIcon />
            <span className="hidden lg:inline">{t.domain}</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setHistoryOpen(true)} aria-label={t.history}>
            <HistoryIcon />
            <span className="hidden lg:inline">{t.history}</span>
          </Button>
          {initial.storefrontUrl && (
            <Button size="icon-sm" variant="ghost" className="hidden sm:inline-flex" render={<a href={initial.storefrontUrl} target="_blank" rel="noreferrer" />} aria-label={t.open}>
              <ExternalLinkIcon />
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            data-testid="theme-toggle"
            aria-label={t.theme}
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          >
            <SunIcon className="hidden dark:block" />
            <MoonIcon className="dark:hidden" />
          </Button>
          <Button size="sm" className="shrink-0 whitespace-nowrap" disabled={(site.published && !state.unpublished) || publishing || state.busy} onClick={() => void publish()}>
            {publishing ? <LoaderCircleIcon className="animate-spin" /> : <RocketIcon />}
            {t.publish}
          </Button>
        </div>
      </header>

      {!site.published && (
        <div
          data-name="preview-banner"
          role="status"
          className={cn(
            'flex w-full min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs',
            site.status === 'expired' || site.expiringSoon ? 'bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100' : 'bg-muted text-foreground',
          )}
        >
          <span className="shrink-0 whitespace-nowrap rounded-full bg-foreground px-2 py-0.5 font-medium text-background">{t.previewBadge}</span>
          {site.daysLeft !== null && <span className="shrink-0 whitespace-nowrap font-medium tabular-nums">{t.daysLeft(site.daysLeft)}</span>}
          <span className="min-w-0 flex-1 basis-48 text-muted-foreground">
            {site.status === 'expired' ? t.expiredNote : site.expiringSoon ? t.soon : t.previewNote}
          </span>
          {site.previewUrl && (
            <button
              type="button"
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 font-medium underline-offset-2 hover:underline"
              onClick={() => {
                void navigator.clipboard?.writeText(site.previewUrl!)
                toast.success(t.copied)
              }}
            >
              <CopyIcon className="size-3.5" /> {t.copyLink}
            </button>
          )}
          <Button size="xs" variant="outline" className="shrink-0 whitespace-nowrap" nativeButton={false} render={<a href={site.checkoutUrl} />}>
            <CreditCardIcon /> {t.subscribe}
          </Button>
        </div>
      )}

      {/* Phone: Chat / Preview switch */}
      <div className="flex shrink-0 border-b p-1 lg:hidden" role="tablist" aria-label="Builder view">
        {(['chat', 'preview'] as const).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={tab === v}
            onClick={() => setTab(v)}
            className={cn(
              'flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md text-sm font-medium transition-colors',
              tab === v ? 'bg-muted text-foreground' : 'text-muted-foreground',
            )}
          >
            {v === 'chat' ? <MessageSquareIcon className="size-4" /> : <MonitorIcon className="size-4" />}
            {v === 'chat' ? t.chat : t.preview}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Chat */}
        <section
          data-name="builder-chat"
          className={cn('min-h-0 w-full flex-col border-r lg:flex lg:w-[420px] lg:shrink-0 xl:w-[460px]', tab === 'chat' ? 'flex' : 'hidden')}
        >
          <div ref={list} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5" aria-live="polite">
            {state.messages.length === 0 ? (
              <div data-name="builder-welcome" className="flex flex-col gap-4 pt-6">
                <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                  <SparklesIcon className="size-5" />
                </span>
                <div>
                  <h1 className="text-xl font-semibold tracking-tight">{t.hello}</h1>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{t.helloSub}</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => {
                        setDraft(s.prompt)
                        input.current?.focus()
                      }}
                      className="rounded-xl border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span className="font-medium">{s.label}</span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{s.prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              state.messages.map((m) => <Bubble key={m.id} message={m} lang={lang} />)
            )}
          </div>

          {/* Composer */}
          <form onSubmit={onSubmit} data-name="builder-composer" className="shrink-0 p-3 pt-0">
            <div className="rounded-2xl border bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/40">
              {selectedTarget && (
                <div className="flex flex-wrap gap-2 px-3 pt-3">
                  <span
                    data-testid="mention-chip"
                    className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
                  >
                    @{selectedTarget.label}
                    <button
                      type="button"
                      aria-label="Clear selected section"
                      className="rounded p-0.5 hover:bg-primary/15"
                      onClick={() => setSelectedTarget(null)}
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                </div>
              )}
              {attached.length > 0 && (
                <div className="flex flex-wrap gap-2 px-3 pt-3">
                  {attached.map((a) => (
                    <span key={a.url} className="flex items-center gap-1.5 rounded-lg border bg-muted/60 py-1 pr-1 pl-1 text-xs">
                      <img src={a.url} alt="" className="size-6 rounded object-cover" />
                      <span className="max-w-28 truncate">{a.kind === 'logo' ? t.attachLogo : a.name}</span>
                      <button type="button" aria-label="Remove" className="rounded p-0.5 hover:bg-muted" onClick={() => setAttached((x) => x.filter((y) => y.url !== a.url))}>
                        <XIcon className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <label htmlFor="builder-message" className="sr-only">
                {t.placeholder}
              </label>
              <textarea
                id="builder-message"
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                rows={2}
                maxLength={2000}
                placeholder={state.built ? t.placeholderEdit : t.placeholder}
                className="block max-h-48 min-h-14 w-full resize-none bg-transparent px-3 pt-3 text-base leading-relaxed outline-none placeholder:text-muted-foreground sm:text-sm"
                style={{ fieldSizing: 'content' } as React.CSSProperties}
              />
              <div className="flex items-center gap-1 px-2 pb-2">
                <AttachButton label={t.attachLogo} icon={<PaperclipIcon />} disabled={uploading || state.busy} onFile={(f) => void attach('logo', f)} />
                <AttachButton label={t.attachImage} icon={<ImageIcon />} disabled={uploading || state.busy} onFile={(f) => void attach('image', f)} />
                {uploading && <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />}
                <Button type="submit" size="icon" className="ml-auto rounded-full" disabled={!draft.trim() || state.busy || outOfCredits} aria-label={t.send}>
                  {state.busy ? <LoaderCircleIcon className="animate-spin" /> : <ArrowUpIcon />}
                </Button>
              </div>
            </div>
          </form>
        </section>

        {/* Preview */}
        <section data-name="builder-preview" className={cn('min-h-0 min-w-0 flex-1 lg:block', tab === 'preview' ? 'block' : 'hidden')}>
          {state.themeCopyId && initial.storefrontUrl ? (
            <PreviewFrame
              storefrontUrl={initial.storefrontUrl}
              copyId={state.themeCopyId}
              reloadKey={state.reloadKey}
              selectedSectionId={selectedTarget?.sectionId ?? null}
              selectedBlockId={selectedTarget?.blockId ?? null}
              labels={sections}
              onPick={pickSection}
              onInlineEdit={(edit) => void handleInlineEdit(edit)}
              device={device}
            />
          ) : (
            <div className="grid h-full place-items-center bg-muted/40 p-6">
              <div className="flex max-w-xs flex-col items-center gap-3 text-center">
                {state.busy ? <LoaderCircleIcon className="size-6 animate-spin text-primary" /> : <MonitorIcon className="size-6 text-muted-foreground" />}
                <p className="text-sm text-muted-foreground">{t.empty}</p>
              </div>
            </div>
          )}
        </section>
      </div>

      <Sheet open={planOpen} onOpenChange={setPlanOpen}>
        <SheetContent side="bottom" data-name="plan-sheet" className="mx-auto max-w-lg rounded-t-2xl">
          <SheetHeader>
            <SheetTitle>{t.planTitle}</SheetTitle>
            <SheetDescription>{t.planBody}</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-5">
            <Button className="w-full" nativeButton={false} render={<a href={site.checkoutUrl} data-testid="plan-checkout" />}>
              <CreditCardIcon /> {t.planGo}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={domainOpen} onOpenChange={setDomainOpen}>
        <SheetContent side="right" data-testid="domain-sheet">
          <SheetHeader>
            <SheetTitle>{t.domainTitle}</SheetTitle>
            <SheetDescription className="sr-only">{t.domainDns}</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 overflow-y-auto px-4 pb-4">
            {dom?.unpaid && <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">{t.domainNeedsPlan}</p>}
            {dom?.domain ? (
              <div className="space-y-3 rounded-xl border p-3" data-testid="domain-current">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 break-all text-sm font-medium">{dom.domain.domain}</p>
                  <span className={cn('rounded-full px-2 py-0.5 text-xs', dom.domain.status === 'verified' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300')}>
                    {dom.domain.status === 'verified' ? t.domainLive : t.domainPending}
                  </span>
                </div>
                {dom.domain.status !== 'verified' && (
                  <>
                    <p className="text-xs text-muted-foreground">{t.domainDns}</p>
                    <ul className="space-y-1 text-xs" aria-label={t.domainRecords}>
                      {dom.domain.records.map((r) => (
                        <li key={r.type + r.name} className="break-all rounded-md bg-muted px-2 py-1 font-mono">{r.type} · {r.name} · {r.value}</li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="flex gap-2">
                  {dom.domain.status !== 'verified' && <Button size="sm" disabled={domBusy} onClick={() => void domainCheck()}>{t.domainCheck}</Button>}
                  <Button size="sm" variant="outline" disabled={domBusy} onClick={() => void domainRemove()}>{t.domainRemove}</Button>
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-2 rounded-xl border p-3">
                  <p className="text-sm font-medium">{t.domainOwn}</p>
                  <div className="flex gap-2">
                    <input
                      data-testid="domain-input"
                      className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-base sm:text-sm"
                      placeholder={t.domainInput}
                      value={domInput}
                      onChange={(e) => setDomInput(e.target.value)}
                      inputMode="url"
                      autoCapitalize="none"
                    />
                    <Button disabled={domBusy || dom?.unpaid || domInput.trim().length < 3} onClick={() => void domainConnect()}>{t.domainConnect}</Button>
                  </div>
                </div>
                <div className="space-y-2 rounded-xl border p-3">
                  <p className="text-sm font-medium">{t.domainBuy}</p>
                  <p className="text-xs text-muted-foreground">{t.domainBuyNote}</p>
                  <Button variant="outline" nativeButton={false} render={<a href={buildDomainBuyHref(dom?.buyUrl ?? 'https://softochain.com/domains', domInput)} target="_blank" rel="noreferrer" data-testid="domain-buy" />}>{t.domainBuyGo}</Button>
                </div>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="right">
          <SheetHeader>
            <SheetTitle>{t.history}</SheetTitle>
            <SheetDescription className="sr-only">{t.noVersions}</SheetDescription>
          </SheetHeader>
          <div className="space-y-2 overflow-y-auto px-4 pb-4">
            {history.length === 0 && <p className="text-sm text-muted-foreground">{t.noVersions}</p>}
            {history.map((m, i) => (
              <div key={m.id} className="flex items-start gap-3 rounded-xl border p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(m.createdAt))}
                    {i === 0 && ' · ✓'}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-sm">{m.text.split('\n')[0]}</p>
                </div>
                <Button size="sm" variant="outline" disabled={state.busy} onClick={() => void restore(m.id)}>
                  {t.restore}
                </Button>
              </div>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

function AttachButton({ label, icon, disabled, onFile }: { label: string; icon: React.ReactNode; disabled: boolean; onFile: (f: File | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => ref.current?.click()} className="text-muted-foreground">
        {icon}
        {label}
      </Button>
      <input
        ref={ref}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        aria-label={label}
        onChange={(e) => {
          onFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </>
  )
}

const SECOND_LEVEL_BD_TLDS = ['.com.bd', '.org.bd', '.net.bd', '.edu.bd', '.ac.bd']

function buildDomainBuyHref(baseBuyUrl: string, rawInput: string): string {
  const url = new URL(baseBuyUrl, 'https://softochain.com')
  const clean = rawInput
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    ?.replace(/^www\./, '')
    .replace(/\.+$/, '') ?? ''
  if (clean) {
    const bdTld = SECOND_LEVEL_BD_TLDS.find((t) => clean.endsWith(t) && clean.length > t.length)
    if (bdTld) {
      url.searchParams.set('q', clean.slice(0, -bdTld.length))
      url.searchParams.set('tld', bdTld)
    } else {
      const dot = clean.lastIndexOf('.')
      if (dot > 0 && dot < clean.length - 1) {
        url.searchParams.set('q', clean.slice(0, dot))
        url.searchParams.set('tld', clean.slice(dot))
      } else {
        url.searchParams.set('q', clean)
      }
    }
  }
  const returnTo =
    typeof window !== 'undefined' && window.location.origin === 'https://aisitebuilder.softochain.com'
      ? window.location.href
      : 'https://aisitebuilder.softochain.com/admin/builder'
  url.searchParams.set('return_to', returnTo)
  return url.toString()
}

function Bubble({ message: m, lang }: { message: Message; lang: 'bn' | 'en' }) {
  if (m.role === 'user') {
    return (
      <div data-testid="msg-user" className="flex flex-col items-end gap-1.5">
        {m.attachments.length > 0 && (
          <div className="flex gap-1.5">
            {m.attachments.map((u) => (
              <img key={u} src={u} alt="" className="size-14 rounded-lg border object-cover" />
            ))}
          </div>
        )}
        <p className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap text-primary-foreground">{m.text}</p>
      </div>
    )
  }
  const failed = m.status === 'failed'
  return (
    <div data-testid="msg-assistant" className="flex gap-2.5">
      <span className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-full', failed ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary')}>
        {failed ? <CircleAlertIcon className="size-4" /> : <SparklesIcon className="size-4" />}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {m.steps && m.streaming && (
          <ol data-testid="steps" className="space-y-1 rounded-xl border bg-muted/40 p-2.5">
            {STEPS.map((s) => {
              const state = m.steps![s]
              return (
                <li key={s} data-state={state} className={cn('flex items-center gap-2 text-xs', state === 'pending' ? 'text-muted-foreground/60' : 'text-foreground')}>
                  {state === 'done' ? (
                    <CheckIcon className="size-3.5 text-emerald-600" />
                  ) : state === 'active' ? (
                    <LoaderCircleIcon className="size-3.5 animate-spin text-primary" />
                  ) : (
                    <span className="size-3.5 rounded-full border" />
                  )}
                  {STEP_LABEL[lang][s]}
                </li>
              )
            })}
          </ol>
        )}
        {m.text && <p className={cn('text-sm leading-relaxed whitespace-pre-wrap', failed && 'text-destructive')}>{m.text}{m.streaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/60 align-text-bottom" />}</p>}
      </div>
    </div>
  )
}
