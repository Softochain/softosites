import type { ToOptions } from '@tanstack/react-router'
import {
  ActivityIcon,
  BellIcon,
  BlocksIcon,
  BookOpenIcon,
  ChartColumnIcon,
  CodeIcon,
  CreditCardIcon,
  DownloadIcon,
  FileTextIcon,
  GlobeIcon,
  LanguagesIcon,
  HardDriveIcon,
  HouseIcon,
  KeyRoundIcon,
  LayersIcon,
  MailIcon,
  MegaphoneIcon,
  MenuIcon,
  NewspaperIcon,
  NotebookTextIcon,
  PackageIcon,
  PercentIcon,
  ScrollTextIcon,
  ServerIcon,
  Share2Icon,
  ShoppingCartIcon,
  TrendingUpIcon,
  SparklesIcon,
  StoreIcon,
  GiftIcon,
  TicketPercentIcon,
  TruckIcon,
  UserCogIcon,
  UsersIcon,
  WebhookIcon,
  WorkflowIcon,
  type LucideIcon,
  ListPlusIcon,
  ToggleRightIcon,
} from 'lucide-react'

export type NavItem = {
  href: NonNullable<ToOptions['to']>
  label: string
  icon: LucideIcon
  /** Only this exact path is active */ exact?: boolean
  /** Hidden from everyone else */ superAdminOnly?: boolean
  /** Hidden until the shop has published a language besides its own */ needsLanguage?: boolean
  /** Hidden while the shop has this feature switched off (SoftoChain: Settings → Features) */ feature?: 'ecommerce'
  /** Pages that belong to this one: shown under it while you are in it or in any of them */
  children?: NavChild[]
  external?: undefined
}

export type NavChild = {
  href: NonNullable<ToOptions['to']>
  label: string
  icon: LucideIcon
}

// A link to a page the API serves (not an admin route): opens in a new tab
export type ExternalNavItem = {
  href: string
  label: string
  icon: LucideIcon
  external: true
  superAdminOnly?: boolean
  needsLanguage?: boolean
  feature?: 'ecommerce'
}

// Add screens here as they're built
export const nav: { label: string; items: NavItem[] }[] = [
  {
    label: 'Store',
    items: [
      { href: '/admin', label: 'Home', icon: HouseIcon, exact: true },
      { href: '/admin/builder', label: 'AI site builder', icon: SparklesIcon },
      { href: '/admin/orders', label: 'Orders', icon: ShoppingCartIcon, feature: 'ecommerce' },
      { href: '/admin/draft-orders', label: 'Drafts', icon: FileTextIcon, feature: 'ecommerce' },
      { href: '/admin/products', label: 'Products', icon: PackageIcon, feature: 'ecommerce' },
      { href: '/admin/collections', label: 'Collections', icon: LayersIcon, feature: 'ecommerce' },
      { href: '/admin/customers', label: 'Customers', icon: UsersIcon, feature: 'ecommerce' },
      { href: '/admin/discounts', label: 'Discounts', icon: TicketPercentIcon, feature: 'ecommerce' },
      { href: '/admin/gift-cards', label: 'Gift cards', icon: GiftIcon, feature: 'ecommerce' },
      {
        href: '/admin/online-store',
        label: 'Online store',
        icon: StoreIcon,
        // The item itself is the theme page (with the picker and editor); these are its other pages
        children: [
          { href: '/admin/online-store/pages', label: 'Pages', icon: NotebookTextIcon },
          { href: '/admin/online-store/blog', label: 'Blog', icon: NewspaperIcon },
          { href: '/admin/online-store/navigation', label: 'Navigation', icon: MenuIcon },
          { href: '/admin/online-store/landing-pages', label: 'Landing pages', icon: MegaphoneIcon },
        ],
      },
      { href: '/admin/translations', label: 'Translations', icon: LanguagesIcon, needsLanguage: true },
      { href: '/admin/apps', label: 'Apps', icon: BlocksIcon, exact: true },
      { href: '/admin/automations', label: 'Automations', icon: WorkflowIcon },
      { href: '/admin/analytics/reports', label: 'Analytics', icon: ChartColumnIcon, feature: 'ecommerce' },
      { href: '/admin/visitors', label: 'Visitors', icon: ActivityIcon },
    ],
  },
  {
    label: 'Platform',
    items: [{ href: '/admin/platform', label: 'Shops & users', icon: ServerIcon, superAdminOnly: true }],
  },
]

// Under /admin/settings the sidebar shows these instead of the main nav, one page each
export const settingsNav: { label: string; items: (NavItem | ExternalNavItem)[] }[] = [
  {
    label: 'Shop',
    items: [
      { href: '/admin/settings/general', label: 'General', icon: StoreIcon },
      { href: '/admin/settings/staff', label: 'Staff', icon: UserCogIcon },
      { href: '/admin/settings/audit-log', label: 'Audit log', icon: ScrollTextIcon },
      { href: '/admin/settings/ai', label: 'AI', icon: SparklesIcon },
      { href: '/admin/settings/domains', label: 'Domains', icon: GlobeIcon },
      { href: '/admin/settings/features', label: 'Features', icon: ToggleRightIcon },
      { href: '/admin/settings/languages', label: 'Languages', icon: LanguagesIcon },
      { href: '/admin/settings/marketing', label: 'Marketing and SEO', icon: TrendingUpIcon },
      { href: '/admin/settings/import', label: 'Import a store', icon: DownloadIcon, feature: 'ecommerce' },
    ],
  },
  {
    label: 'Checkout',
    items: [
      { href: '/admin/settings/payments', label: 'Payments', icon: CreditCardIcon, feature: 'ecommerce' },
      { href: '/admin/settings/shipping', label: 'Shipping', icon: TruckIcon, feature: 'ecommerce' },
      { href: '/admin/settings/taxes', label: 'Taxes', icon: PercentIcon, feature: 'ecommerce' },
    ],
  },
  {
    label: 'Files',
    items: [{ href: '/admin/settings/storage', label: 'Storage', icon: HardDriveIcon }],
  },
  {
    label: 'Email',
    items: [
      { href: '/admin/settings/email', label: 'Sending', icon: MailIcon },
      { href: '/admin/settings/notifications', label: 'Notifications', icon: BellIcon },
    ],
  },
  {
    label: 'Developers',
    items: [
      { href: '/admin/settings/custom-fields', label: 'Custom fields', icon: ListPlusIcon },
      { href: '/admin/settings/channels', label: 'Sales channels', icon: Share2Icon },
      { href: '/admin/settings/marketplace', label: 'Marketplace', icon: BlocksIcon, superAdminOnly: true },
      { href: '/admin/settings/storefront-keys', label: 'Storefront keys', icon: KeyRoundIcon },
      { href: '/admin/settings/api-tokens', label: 'API tokens', icon: CodeIcon },
      { href: '/admin/settings/webhooks', label: 'Webhooks', icon: WebhookIcon },
      { href: '/api/v1/docs', label: 'API reference', icon: BookOpenIcon, external: true },
    ],
  },
]
