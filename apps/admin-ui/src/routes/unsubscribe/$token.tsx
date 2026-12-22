import { createFileRoute } from '@tanstack/react-router'
import { UnsubscribePage } from '@/screens/unsubscribe/unsubscribe-page'
import { getUnsubscribe } from '@/screens/unsubscribe/functions'

export const Route = createFileRoute('/unsubscribe/$token')({
  // RFC 8058 one-click: mail apps (Gmail, Outlook) POST "List-Unsubscribe=One-Click" here from their own button.
  // Opening the link (GET) still only shows the page with its confirm button, so link scanners unsubscribe no one.
  server: {
    handlers: {
      // Loaded on the server only, so the database code never reaches the browser bundle
      POST: async ({ params }: { params: { token: string } }) =>
        (await import('@/screens/unsubscribe/one-click.server')).oneClickUnsubscribe(params.token),
    },
  },
  loader: ({ params }) => getUnsubscribe({ data: params.token }),
  head: () => ({ meta: [{ title: 'Unsubscribe' }, { name: 'robots', content: 'noindex,nofollow' }] }),
  component: UnsubscribeRoute,
})

function UnsubscribeRoute() {
  const data = Route.useLoaderData()
  const { token } = Route.useParams()
  return data ? (
    <UnsubscribePage token={token} email={data.email} shopName={data.shopName} />
  ) : (
    <main className="mx-auto max-w-md p-10 text-center">This unsubscribe link is not valid.</main>
  )
}
