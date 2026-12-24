import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { LoaderCircleIcon } from 'lucide-react'
import { orpc } from '@/lib/orpc'
import { AiBuilder, type BuilderStateData } from '@/screens/builder/ai-builder'

// The AI site builder (chat + live preview), full screen. The customer lands here from the SoftoChain dashboard's
// "Build with AI" button (SSO with next=/admin/builder).
export const Route = createFileRoute('/admin/builder/')({
  staticData: { standalone: true },
  head: () => ({ meta: [{ title: 'AI site builder' }] }),
  component: AiBuilderPage,
})

function AiBuilderPage() {
  const { data, error, isPending } = useQuery({ ...orpc.admin.builder.state.queryOptions(), staleTime: Infinity, refetchOnWindowFocus: false })
  if (isPending) {
    return (
      <div className="grid h-dvh place-items-center">
        <LoaderCircleIcon className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    )
  }
  if (error || !data) {
    return (
      <div className="grid h-dvh place-items-center p-6 text-center text-sm text-destructive">
        {error instanceof Error ? error.message : 'The AI builder could not load.'}
      </div>
    )
  }
  return <AiBuilder initial={data as unknown as BuilderStateData} />
}
