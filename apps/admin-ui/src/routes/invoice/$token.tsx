import { createFileRoute } from '@tanstack/react-router'
import { PublicInvoice } from '@/screens/invoice/public-invoice'

// Public: the buyer opens a draft order's invoice link (no login)
export const Route = createFileRoute('/invoice/$token')({
  head: () => ({ meta: [{ title: 'Your order' }, { name: 'robots', content: 'noindex,nofollow' }] }),
  component: InvoiceRoute,
})

function InvoiceRoute() {
  const { token } = Route.useParams()
  return <PublicInvoice token={token} />
}
