// What the app asks ShopNex, through the shop's Admin API with the app's own token: the POS routes of the orders module
// (sales, returns, search, daily report), whether the plan includes POS, whether a staff member may use it, orders for
// receipts and returns, and the shop's email. One small interface, so the routes can be tested without a ShopNex.
import type { AdminClient } from '@shopnex/app'

export type CoreOrder = {
  id: string
  orderNumber: number
  createdAt: string
  currency?: string
  subtotalCents: number
  discountCents: number
  taxCents: number
  taxesIncluded?: boolean
  totalCents: number
  financialStatus?: string
  paymentMethodName?: string | null
  tags?: string[] | null
  items: {
    id: string
    title: string
    variantTitle: string | null
    sku?: string | null
    quantity: number
    unitPriceCents: number
    discountCents: number
    refundedQuantity?: number
  }[]
  customer?: { id: string; name?: string | null; email?: string | null; phone?: string | null } | null
  refunds?: { id: string; amountCents: number; createdAt: string }[]
}

export type SaleResult = {
  replayed: boolean
  order: CoreOrder
  changeCents: number
  dueCents: number
  stockConflicts: { variantId: string; quantity: number }[]
}

export type PosCore = {
  /** Whether the plan includes POS, and how many outlets (active registers) it allows: null = no limit */
  plan(): Promise<{ entitled: boolean; outlets: number | null }>
  access(userId: string): Promise<{ allowed: boolean; role: string | null; name: string | null }>
  createSale(body: Record<string, unknown>): Promise<SaleResult>
  refund(orderId: string, body: Record<string, unknown>): Promise<CoreOrder>
  order(orderId: string): Promise<CoreOrder>
  variants(q: string, limit?: number): Promise<unknown[]>
  customers(q: string): Promise<unknown[]>
  daily(query: { from: string; to: string; tzOffsetMinutes: number }): Promise<unknown[]>
  sendEmail(body: { to: string; subject: string; text: string; html?: string }): Promise<{ sent: boolean }>
}

const q = (params: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()

export function adminCore(admin: AdminClient): PosCore {
  return {
    async plan() {
      const features = await admin.get<{ entitlements?: { pos?: boolean; posOutlets?: number | null } }>('/features')
      // An install without SoftoChain plans answers without entitlements: POS is allowed there. An older ShopNex without
      // `posOutlets` sets no outlet limit.
      const outlets = features.entitlements?.posOutlets
      return {
        entitled: features.entitlements?.pos !== false,
        outlets: typeof outlets === 'number' && Number.isFinite(outlets) ? Math.max(0, Math.floor(outlets)) : null,
      }
    },
    access: (userId) => admin.get(`/staff/pos-access/${encodeURIComponent(userId)}`),
    createSale: (body) => admin.post('/pos/sales', body),
    refund: (orderId, body) => admin.post(`/pos/sales/${encodeURIComponent(orderId)}/refund`, body),
    order: (orderId) => admin.get(`/orders/${encodeURIComponent(orderId)}`),
    variants: (search, limit = 30) => admin.get(`/pos/variants?${q({ q: search, limit })}`),
    customers: (search) => admin.get(`/pos/customers?${q({ q: search })}`),
    daily: (query) => admin.get(`/pos/reports/daily?${q(query)}`),
    sendEmail: (body) => admin.post('/email/send', body),
  }
}
