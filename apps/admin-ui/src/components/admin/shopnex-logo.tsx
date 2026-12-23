import { useState, type CSSProperties } from 'react'
import { cn } from 'cn'
import { useBrand } from '@/lib/brand'

const LOADER_CYCLE_MS = 2200

// The SoftoSites mark: an S in a rounded tile. Drawn in currentColor, so it follows the text color.
export function ShopnexLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 500 500" className={className} fill="none" stroke="currentColor" strokeWidth={30} aria-hidden>
      <path d="M 150 70 H 350 C 394 70 430 106 430 150 V 350 C 430 394 394 430 350 430 H 150 C 106 430 70 394 70 350 V 150 C 70 106 106 70 150 70 Z" />
      <path d="M 322 168 C 300 140 262 130 228 134 C 186 139 160 165 164 200 C 168 236 205 245 250 254 C 295 263 336 274 338 312 C 340 350 306 370 262 370 C 224 370 192 356 172 330" />
    </svg>
  )
}

// The mark drawing itself in, then wiping out from the start, in a loop: a loading state for previews and
// other empty panels.
// Stands still (dimmed) for people who prefer reduced motion.
export function ShopnexLoader({ className }: { className?: string }) {
  // Start mid-cycle, where the page's clock is, so a loader that replaces another carries on instead of starting over
  const [phase] = useState(() =>
    typeof document === 'undefined' ? 0 : -((document.timeline.currentTime as number) % LOADER_CYCLE_MS),
  )
  return (
    <svg
      viewBox="0 0 500 500"
      className={cn('shopnex-loader', className)}
      style={{ '--shopnex-phase': `${phase}ms` } as CSSProperties}
      suppressHydrationWarning
      fill="none"
      stroke="currentColor"
      strokeWidth={30}
      strokeLinecap="round"
      strokeLinejoin="round"
      role="status"
      aria-label="Loading"
    >
      <style>{`
        .shopnex-loader path { stroke-dasharray: 1; animation: shopnex-draw ${LOADER_CYCLE_MS}ms ease-in-out infinite; animation-delay: var(--shopnex-phase, 0ms); }
        .shopnex-loader path + path { animation-delay: calc(var(--shopnex-phase, 0ms) + 200ms); }
        @keyframes shopnex-draw {
          0% { stroke-dashoffset: 1; }
          45% { stroke-dashoffset: 0; }
          55% { stroke-dashoffset: 0; }
          100% { stroke-dashoffset: -1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .shopnex-loader path { animation: none; stroke-dashoffset: 0; opacity: 0.4; }
        }
      `}</style>
      <path
        pathLength={1}
        d="M 150 70 H 350 C 394 70 430 106 430 150 V 350 C 430 394 394 430 350 430 H 150 C 106 430 70 394 70 350 V 150 C 70 106 106 70 150 70 Z"
      />
      <path
        pathLength={1}
        d="M 322 168 C 300 140 262 130 228 134 C 186 139 160 165 164 200 C 168 236 205 245 250 254 C 295 263 336 274 338 312 C 340 350 306 370 262 370 C 224 370 192 356 172 330"
      />
    </svg>
  )
}

// The mark in a bordered tile, matching the sidebar's "Back to admin" button.
// `size-*!` on the logo beats parents that size every svg, like the sidebar menu button.
export function ShopnexBadge({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const { logoUrl, name } = useBrand()
  // A platform logo (PLATFORM_LOGO_URL) replaces the mark, filling the tile
  if (logoUrl)
    return (
      <img
        src={logoUrl}
        alt={name}
        className={cn('aspect-square shrink-0 object-contain', size === 'sm' ? 'size-8 rounded-lg' : 'size-12 rounded-xl')}
      />
    )
  return (
    <div
      className={cn(
        'flex aspect-square shrink-0 items-center justify-center border',
        size === 'sm' ? 'size-8 rounded-lg' : 'size-12 rounded-xl',
      )}
    >
      <ShopnexLogo className={size === 'sm' ? 'size-5!' : 'size-7!'} />
    </div>
  )
}

// Logo and name, shown above the sign-in, setup, invite and app consent cards
export function ShopnexBrand() {
  const { name } = useBrand()
  return (
    <div className="mb-6 flex flex-col items-center gap-3 text-lg font-semibold">
      <ShopnexBadge size="lg" />
      {name}
    </div>
  )
}
