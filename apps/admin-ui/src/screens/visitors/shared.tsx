import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { countryName } from '@/lib/countries'

/** Flag emoji from a two-letter country code (regional indicator letters) */
export function flag(code: string | null | undefined) {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '🏳️'
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}

export function countryLabel(code: string | null | undefined) {
  return code ? countryName(code) : 'Unknown'
}

/** 75 → "1m 15s", 4000 → "1h 6m" */
export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export const number = (n: number) => n.toLocaleString('en')
export const percent = (n: number | null) => (n == null ? '—' : `${(n * 100).toFixed(1)}%`)

/** Tabs between the three Visitors pages */
export function VisitorsTabs({ active }: { active: 'live' | 'history' | 'settings' }) {
  const tabs = [
    { key: 'live', to: '/admin/visitors', label: 'Live' },
    { key: 'history', to: '/admin/visitors/history', label: 'History' },
    { key: 'settings', to: '/admin/visitors/settings', label: 'Settings' },
  ] as const
  return (
    <nav className="flex gap-1 border-b" aria-label="Visitors">
      {tabs.map((t) => (
        <Link
          key={t.key}
          to={t.to}
          className={cn(
            '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
            active === t.key ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
          aria-current={active === t.key ? 'page' : undefined}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  )
}

/** A ranked list with a proportional bar behind each row */
export function BarList({
  items,
  empty = 'Nothing yet.',
  render,
}: {
  items: { key: string; value: number; label?: React.ReactNode; extra?: React.ReactNode }[]
  empty?: string
  render?: (v: number) => string
}) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>
  const max = Math.max(...items.map((i) => i.value), 1)
  return (
    <ul className="space-y-1">
      {items.map((i) => (
        <li key={i.key} className="relative flex items-center justify-between gap-3 rounded px-2 py-1 text-sm">
          <span className="absolute inset-y-0 left-0 rounded bg-primary/10" style={{ width: `${(i.value / max) * 100}%` }} />
          <span className="relative min-w-0 truncate">{i.label ?? i.key}</span>
          <span className="relative shrink-0 tabular-nums text-muted-foreground">
            {i.extra}
            {render ? render(i.value) : number(i.value)}
          </span>
        </li>
      ))}
    </ul>
  )
}
