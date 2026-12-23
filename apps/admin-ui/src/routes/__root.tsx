import { QueryClientProvider } from '@tanstack/react-query'
import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DEFAULT_BRAND, getBrand } from '@/lib/brand'
import '../styles.css'

export interface RouterContext {
  queryClient: QueryClient
}

export const Route = createRootRouteWithContext<RouterContext>()({
  // The platform name and logo (PLATFORM_NAME etc.): read once, they only change with a restart
  loader: async () => ({ brand: await getBrand() }),
  staleTime: Infinity,
  head: ({ loaderData }) => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: `Admin · ${loaderData?.brand.name ?? DEFAULT_BRAND.name}` },
      { name: 'theme-color', content: '#10b981' },
      { name: 'darkreader-lock', content: 'true' },
      // Imported images (products, collections, descriptions) stay on the old store, and many refuse another site's Referer
      { name: 'referrer', content: 'same-origin' },
    ],
    links: [
      { rel: 'apple-touch-icon', href: '/pwa/apple-touch-icon.png' },
      {
        rel: 'icon',
        href: loaderData?.brand.faviconUrl ?? DEFAULT_BRAND.faviconUrl,
        ...((loaderData?.brand.faviconUrl ?? DEFAULT_BRAND.faviconUrl).endsWith('.svg') && { type: 'image/svg+xml' }),
      },
    ],
  }),
  component: RootComponent,
})

function RootComponent() {
  return (
    <RootDocument>
      <QueryClientProvider client={Route.useRouteContext().queryClient}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <TooltipProvider>
            <Outlet />
          </TooltipProvider>
          <Toaster />
        </ThemeProvider>
      </QueryClientProvider>
    </RootDocument>
  )
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
