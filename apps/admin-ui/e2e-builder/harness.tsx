// Browser-test harness for the AI builder screen: the real component (screens/builder/ai-builder.tsx) and the real oRPC
// client, against server.ts (a mock of admin.builder.* speaking the oRPC protocol, streaming included). Used by
// e2e/builder/ai-builder.spec.ts for the chat flow and the screenshots; not part of the app bundle.
import './harness.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import { Toaster } from '@/components/ui/sonner'
import { orpc } from '@/lib/orpc'
import { AiBuilder, type BuilderStateData } from '@/screens/builder/ai-builder'

function Page() {
  const { data } = useQuery(orpc.admin.builder.state.queryOptions())
  if (!data) return <p>Loading…</p>
  return <AiBuilder initial={data as unknown as BuilderStateData} />
}

const root = createRootRoute()
const builder = createRoute({ getParentRoute: () => root, path: '/admin/builder', component: Page })
const admin = createRoute({ getParentRoute: () => root, path: '/admin', component: () => <p>Admin home</p> })
const router = createRouter({ routeTree: root.addChildren([builder, admin]), history: createMemoryHistory({ initialEntries: ['/admin/builder'] }) })
const queryClient = new QueryClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <RouterProvider router={router} />
        <Toaster />
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
