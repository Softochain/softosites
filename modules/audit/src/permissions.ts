// Granular staff permissions (SoftoChain WS-8): which admin areas a plain staff member (role member) may open. Owners,
// admins and super admins always have every area; a member with no list (null) too, as before permissions existed.
//
// The area of a route is decided by its admin router key: `['admin', key, procedure]` (see modules/api/src/router.ts).
// A key this file does not know counts as settings, so a new module is closed to restricted members until it is listed.
// A few routes every staff member needs to use the admin at all stay open (OPEN_ROUTES), and a few reads are shared by
// the areas whose pages show them (an order picks products, a customer page lists their orders).

export const STAFF_PERMISSIONS = ['orders', 'products', 'customers', 'marketing', 'reports', 'settings', 'pos'] as const
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number]

export const PERMISSION_LABELS: Record<StaffPermission, string> = {
  orders: 'Orders',
  products: 'Products',
  customers: 'Customers',
  marketing: 'Marketing and online store',
  reports: 'Reports',
  settings: 'Settings',
  // SoftoChain POS: ring up sales at the counter in the POS app (apps/pos), open and close registers, take returns
  pos: 'Point of sale',
}

export const isStaffPermission = (value: unknown): value is StaffPermission =>
  typeof value === 'string' && (STAFF_PERMISSIONS as readonly string[]).includes(value)

/** The area of each admin router key. Anything else (shop, staff, domains, payments, shipping, taxes, tokens…) is settings. */
const AREA_OF_KEY: Readonly<Record<string, StaffPermission>> = {
  // Orders: the orders themselves (with their payments and refunds), draft orders, gift cards
  orders: 'orders',
  draftOrders: 'orders',
  drafts: 'orders',
  giftCards: 'orders',
  // Products: the catalog and what feeds it
  products: 'products',
  collections: 'products',
  customFields: 'products',
  files: 'products',
  storeImport: 'products',
  languages: 'products',
  translations: 'products',
  // Customers
  customers: 'customers',
  // Marketing and the online store
  discounts: 'marketing',
  menus: 'marketing',
  pages: 'marketing',
  blog: 'marketing',
  blogPosts: 'marketing',
  blogCategories: 'marketing',
  landingPages: 'marketing',
  themes: 'marketing',
  builder: 'marketing',
  visitors: 'marketing',
  automations: 'marketing',
  emailTemplates: 'marketing',
  marketing: 'marketing',
  reviews: 'marketing',
  // Reports
  analytics: 'reports',
  reports: 'reports',
  auditLog: 'reports',
  // Point of sale (the POS app's core routes, admin.pos)
  pos: 'pos',
}

/**
 * Routes every staff member can call, whatever their areas: what the admin shell loads on every page and the signed-in
 * person's own account. `key` opens a whole router key, `key.procedure` one route.
 * - features: which admin sections exist for the shop (sidebar, shop standing banner)
 * - shop.get: the shop's name, currency and URLs that every page formats with (read only; shop.update stays settings)
 * - languages.list: the sidebar shows Translations only once the shop has a language
 * - staff.me: the person's own role, areas and 2FA state (the sidebar hides what they can't open)
 * - ai.capabilities / ai.run / ai.feedback: the writing helper inside editors of every area; it only returns text, the
 *   page's own (gated) route saves it
 */
export const OPEN_ROUTES: ReadonlySet<string> = new Set([
  'features',
  'shop.get',
  'languages.list',
  'staff.me',
  'ai.capabilities',
  'ai.run',
  'ai.feedback',
])

/** Reads another area's pages show: who else may read a key (GET only) */
const SHARED_READS: Readonly<Record<string, readonly StaffPermission[]>> = {
  // An order picks products and a customer; the online store links to products and collections
  products: ['orders', 'marketing'],
  collections: ['orders', 'marketing'],
  customers: ['orders'],
  // A customer's page lists their orders
  orders: ['customers'],
  // Publishing a product to its sales channels
  channels: ['products'],
  // The custom fields card of orders, customers and the automations editor
  customFields: ['orders', 'customers', 'marketing'],
}

/** Writes another area needs: images in pages and posts, translations of pages */
const SHARED_WRITES: Readonly<Record<string, readonly StaffPermission[]>> = {
  files: ['marketing'],
  languages: ['marketing'],
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The area an admin route belongs to (the audit log files every row under one). Unknown keys are settings. */
export function areaOfRoute(path: readonly string[]): StaffPermission {
  const key = path[1]
  return (key && AREA_OF_KEY[key]) || 'settings'
}

/** Open to every staff member, or the areas any one of which lets a member call the route */
export function routeAccess(path: readonly string[], method = 'POST'): 'open' | readonly StaffPermission[] {
  const [surface, key, procedure] = path
  if (surface !== 'admin' || !key) return 'open'
  if (OPEN_ROUTES.has(key) || (procedure && OPEN_ROUTES.has(`${key}.${procedure}`))) return 'open'
  const areas = new Set<StaffPermission>([areaOfRoute(path)])
  for (const area of SHARED_WRITES[key] ?? []) areas.add(area)
  if (READS.has(method.toUpperCase())) for (const area of SHARED_READS[key] ?? []) areas.add(area)
  return [...areas]
}

/** Whether a member with these areas (null = all) may call the route */
export function canCallRoute(permissions: readonly string[] | null, path: readonly string[], method?: string) {
  if (permissions === null) return true
  const access = routeAccess(path, method)
  return access === 'open' || access.some((area) => permissions.includes(area))
}

/**
 * SoftoChain POS: may this person ring up sales in the POS app? Owners, admins, super admins and unrestricted members
 * always; a restricted member only with the `pos` area. Someone who is not a member of the shop never.
 */
export function canUsePos(input: {
  role: string | null | undefined
  superAdmin?: boolean
  permissions: readonly string[] | null | undefined
}): boolean {
  if (input.superAdmin) return true
  if (!input.role) return false
  return effectivePermissions(input).includes('pos')
}

/** What a member can open, as a full list: every area for owners, admins, super admins and unrestricted members */
export function effectivePermissions(input: {
  role: string | null | undefined
  superAdmin?: boolean
  permissions: readonly string[] | null | undefined
}): StaffPermission[] {
  if (input.superAdmin || input.role !== 'member' || !input.permissions) return [...STAFF_PERMISSIONS]
  return STAFF_PERMISSIONS.filter((area) => input.permissions!.includes(area))
}
