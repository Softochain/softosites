import { useQuery } from '@tanstack/react-query'
import type { ExternalNavItem, NavItem } from '@/components/admin/nav'
import { useEcommerceEnabled } from '@/lib/features'
import { orpc } from '@/lib/orpc'

/**
 * The staff permission area a page needs (the API enforces the same areas, see modules/audit/src/permissions.ts).
 * Home and anything not listed is open to every staff member; settings pages are for owners and admins anyway.
 */
const AREA_OF_PAGE: [prefix: string, area: string][] = [
  ['/admin/orders', 'orders'],
  ['/admin/gift-cards', 'orders'],
  ['/admin/products', 'products'],
  ['/admin/collections', 'products'],
  ['/admin/translations', 'products'],
  ['/admin/import', 'products'],
  ['/admin/customers', 'customers'],
  ['/admin/discounts', 'marketing'],
  ['/admin/online-store', 'marketing'],
  ['/admin/automations', 'marketing'],
  ['/admin/visitors', 'marketing'],
  ['/admin/analytics', 'reports'],
  ['/admin/apps', 'settings'],
]
export const areaOfPage = (href: string) =>
  AREA_OF_PAGE.find(([prefix]) => href === prefix || href.startsWith(`${prefix}/`))?.[1]

/** The signed-in person's staff areas: `can(area)` is true for all unless an owner or admin limited them */
export function useStaffAccess() {
  const me = useQuery({ ...orpc.admin.staff.me.queryOptions(), staleTime: 30_000 })
  const restricted = me.data?.restricted ?? false
  const permissions: readonly string[] = me.data?.permissions ?? []
  return { me: me.data, restricted, can: (area: string | undefined) => !restricted || !area || permissions.includes(area) }
}

/** Which nav items to show: not the super admin ones to everyone else, not Translations before there is a language, not the areas a restricted staff member can't open. The sidebar and the ⌘K search both use it. */
export function useNavFilter(superAdmin: boolean) {
  const languages = useQuery(orpc.admin.languages.list.queryOptions())
  const hasLanguage = !!languages.data?.languages.length
  const ecommerce = useEcommerceEnabled()
  const access = useStaffAccess()
  return (item: NavItem | ExternalNavItem) =>
    (superAdmin || !item.superAdminOnly) && (hasLanguage || !item.needsLanguage) &&
    (ecommerce || item.feature !== 'ecommerce') &&
    (item.external || access.can(areaOfPage(item.href)))
}
