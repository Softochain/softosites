import { useQuery } from '@tanstack/react-query'
import { orpc } from '@/lib/orpc'

/** Admin pages that exist only while the shop's ecommerce feature is on (the server refuses their API routes otherwise) */
export const ECOMMERCE_PATHS = [
  '/admin/orders',
  '/admin/products',
  '/admin/collections',
  '/admin/customers',
  '/admin/discounts',
  '/admin/gift-cards',
  '/admin/analytics',
  '/admin/settings/payments',
  '/admin/settings/shipping',
  '/admin/settings/taxes',
  '/admin/settings/import',
]

export const isEcommercePath = (pathname: string) =>
  ECOMMERCE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))

/** Whether ecommerce is on for this shop. True until the answer is in, so nothing flashes away. */
export function useEcommerceEnabled() {
  const { data } = useQuery(orpc.admin.features.get.queryOptions())
  return data ? data.features.ecommerce.enabled : true
}
