// Reports (Analytics → Reports): sales by day, product and collection, top customers and low stock, for a run of whole
// days [from, to] in the viewer's timezone, like the home dashboard (analytics.ts). What counts as a sale is the same:
// every order that isn't cancelled, voided or fully refunded. Money is in the shop currency's minor units (cents).
//
// Per order: gross sales = subtotal (line prices before discounts), discounts = order + shipping discounts, refunds =
// successful refund transactions of the counted orders (partial refunds; fully refunded orders aren't counted at all),
// net sales = gross - discounts - refunds, total = what the customer paid (subtotal + shipping - discounts + tax) minus
// refunds. Refunds are attributed to the day the order was placed. When the shop's prices include tax, tax is part of
// gross sales and is not added to the total again (orders.total_cents already reflects that).
import { sql, type SQL } from 'drizzle-orm'
import { all, type Conn } from '@shopnex/db'
import { counted, localDate, resolveTimezone } from './analytics'

export type ReportRange = {
  /** First day, YYYY-MM-DD in `timezone` */
  from: string
  /** Last day (inclusive), YYYY-MM-DD in `timezone` */
  to: string
  /** IANA timezone the days are cut in */
  timezone: string
}

export type Page = { limit: number; offset: number }

/** Lists are paged; the API caps a page at this many rows */
export const MAX_PAGE = 500
/** A range is at most this many days */
export const MAX_DAYS = 731

// The coarse created_at bound uses the (shop_id, created_at) index; the exact cut is on the local date. Two days either
// side covers every UTC offset (-12h to +14h) whatever the database session's timezone.
function inRange(range: ReportRange, timezone: string) {
  return sql`o.created_at >= (${range.from}::date - 2) and o.created_at < (${range.to}::date + 3)
    and ${localDate(timezone)} between ${range.from}::date and ${range.to}::date`
}

/** The YYYY-MM-DD days from `from` to `to`, inclusive */
export function daysBetween(from: string, to: string) {
  const days: string[] = []
  const end = new Date(`${to}T00:00:00Z`).getTime()
  for (let d = new Date(`${from}T00:00:00Z`); d.getTime() <= end && days.length <= MAX_DAYS;) {
    days.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return days
}

export type SalesDay = {
  date: string
  orders: number
  grossSalesCents: number
  discountsCents: number
  refundsCents: number
  netSalesCents: number
  shippingCents: number
  taxCents: number
  totalSalesCents: number
}

const toNumber = (v: string | number | null | undefined) => Number(v ?? 0)

export async function salesByDay(shopId: string, range: ReportRange, conn: Conn) {
  const timezone = await resolveTimezone(range.timezone, conn)
  const { rows } = await conn.execute<{
    day: string
    orders: number
    gross: string
    discounts: string
    shipping: string
    tax: string
    total: string
    refunds: string
  }>(sql`
    select to_char(${localDate(timezone)}, 'YYYY-MM-DD') as day,
           count(*)::int as orders,
           coalesce(sum(o.subtotal_cents), 0)::bigint as gross,
           coalesce(sum(o.discount_cents), 0)::bigint as discounts,
           coalesce(sum(o.shipping_cents), 0)::bigint as shipping,
           coalesce(sum(o.tax_cents), 0)::bigint as tax,
           coalesce(sum(o.total_cents), 0)::bigint as total,
           coalesce(sum(r.refunded), 0)::bigint as refunds
    from orders o
    left join lateral (
      select sum(t.amount_cents) as refunded from order_transactions t
      where t.order_id = o.id and t.kind = 'refund' and t.status = 'success'
    ) r on true
    where o.shop_id = ${shopId} and ${counted} and ${inRange(range, timezone)}
    group by 1`)

  const byDay = new Map(rows.map((r) => [r.day, r]))
  const days: SalesDay[] = daysBetween(range.from, range.to).map((date) => {
    const r = byDay.get(date)
    const gross = toNumber(r?.gross)
    const discounts = toNumber(r?.discounts)
    const refunds = toNumber(r?.refunds)
    return {
      date,
      orders: r?.orders ?? 0,
      grossSalesCents: gross,
      discountsCents: discounts,
      refundsCents: refunds,
      netSalesCents: gross - discounts - refunds,
      shippingCents: toNumber(r?.shipping),
      taxCents: toNumber(r?.tax),
      totalSalesCents: toNumber(r?.total) - refunds,
    }
  })
  const keys = [
    'orders',
    'grossSalesCents',
    'discountsCents',
    'refundsCents',
    'netSalesCents',
    'shippingCents',
    'taxCents',
    'totalSalesCents',
  ] as const
  const totals = Object.fromEntries(keys.map((k) => [k, days.reduce((s, d) => s + d[k], 0)])) as Omit<SalesDay, 'date'>
  return { days, totals }
}

/** One page of a grouped query, and how many groups there are in all */
async function paged<T>(grouped: SQL, orderBy: SQL, page: Page, conn: Conn) {
  const [rows, count] = await all(conn, [
    () =>
      conn.execute<T & Record<string, unknown>>(sql`
      select * from (${grouped}) g order by ${orderBy} limit ${page.limit} offset ${page.offset}`),
    () => conn.execute<{ total: number }>(sql`select count(*)::int as total from (${grouped}) g`),
  ])
  return { rows: rows.rows as T[], total: count.rows[0]?.total ?? 0 }
}

export async function salesByProduct(shopId: string, range: ReportRange, page: Page, conn: Conn) {
  const timezone = await resolveTimezone(range.timezone, conn)
  // A deleted product (product_id set null) is reported under the title it was ordered with
  const grouped = sql`
    select i.product_id,
           coalesce(max(p.title), max(i.title)) as title,
           sum(i.quantity)::bigint as quantity,
           sum(i.unit_price_cents * i.quantity - i.discount_cents)::bigint as sales,
           count(distinct o.id)::int as orders
    from order_items i
    join orders o on o.id = i.order_id
    left join products p on p.id = i.product_id
    where o.shop_id = ${shopId} and ${counted} and ${inRange(range, timezone)}
    group by i.product_id, case when i.product_id is null then i.title end`
  const { rows, total } = await paged<{
    product_id: string | null
    title: string
    quantity: string
    sales: string
    orders: number
  }>(grouped, sql`g.sales desc, g.title`, page, conn)
  return {
    items: rows.map((r) => ({
      productId: r.product_id,
      title: r.title,
      quantity: toNumber(r.quantity),
      salesCents: toNumber(r.sales),
      orders: r.orders,
    })),
    total,
  }
}

// A product in several collections counts in each of them; products in none aren't listed
export async function salesByCollection(shopId: string, range: ReportRange, page: Page, conn: Conn) {
  const timezone = await resolveTimezone(range.timezone, conn)
  const grouped = sql`
    select c.id as collection_id, c.title,
           sum(i.quantity)::bigint as quantity,
           sum(i.unit_price_cents * i.quantity - i.discount_cents)::bigint as sales,
           count(distinct o.id)::int as orders
    from order_items i
    join orders o on o.id = i.order_id
    join product_collections pc on pc.product_id = i.product_id
    join collections c on c.id = pc.collection_id and c.shop_id = ${shopId}
    where o.shop_id = ${shopId} and ${counted} and ${inRange(range, timezone)}
    group by c.id, c.title`
  const { rows, total } = await paged<{
    collection_id: string
    title: string
    quantity: string
    sales: string
    orders: number
  }>(grouped, sql`g.sales desc, g.title`, page, conn)
  return {
    items: rows.map((r) => ({
      collectionId: r.collection_id,
      title: r.title,
      quantity: toNumber(r.quantity),
      salesCents: toNumber(r.sales),
      orders: r.orders,
    })),
    total,
  }
}

// Customers with an account; guest orders (no customer) aren't grouped by email
export async function topCustomers(shopId: string, range: ReportRange, page: Page, conn: Conn) {
  const timezone = await resolveTimezone(range.timezone, conn)
  const grouped = sql`
    select o.customer_id, max(c.name) as name, max(c.email) as email,
           count(*)::int as orders,
           sum(o.total_cents)::bigint as spent,
           to_char(max(o.created_at::timestamptz at time zone ${timezone}), 'YYYY-MM-DD HH24:MI') as last_order_at
    from orders o
    join customers c on c.id = o.customer_id
    where o.shop_id = ${shopId} and ${counted} and ${inRange(range, timezone)}
    group by o.customer_id`
  const { rows, total } = await paged<{
    customer_id: string
    name: string | null
    email: string
    orders: number
    spent: string
    last_order_at: string
  }>(grouped, sql`g.spent desc, g.orders desc, g.email`, page, conn)
  return {
    items: rows.map((r) => ({
      customerId: r.customer_id,
      name: r.name,
      email: r.email,
      orders: r.orders,
      spentCents: toNumber(r.spent),
      /** Local time in the report's timezone, YYYY-MM-DD HH:MM */
      lastOrderAt: r.last_order_at,
    })),
    total,
  }
}

// Variants that track inventory (inventory_quantity not null) at or below the threshold; archived products are left out
export async function lowStock(shopId: string, input: { threshold: number }, page: Page, conn: Conn) {
  const grouped = sql`
    select v.id as variant_id, v.product_id, p.title as product_title, v.title as variant_title, v.options_key,
           v.sku, v.inventory_quantity as quantity
    from product_variants v
    join products p on p.id = v.product_id
    where v.shop_id = ${shopId} and p.status <> 'archived'
      and v.inventory_quantity is not null and v.inventory_quantity <= ${input.threshold}`
  const { rows, total } = await paged<{
    variant_id: string
    product_id: string
    product_title: string
    variant_title: string
    options_key: string
    sku: string | null
    quantity: number
  }>(grouped, sql`g.quantity, g.product_title, g.variant_title`, page, conn)
  return {
    items: rows.map((r) => ({
      variantId: r.variant_id,
      productId: r.product_id,
      productTitle: r.product_title,
      // The hidden default variant of a product without options has no title of its own to show
      variantTitle: r.options_key === '' ? null : r.variant_title,
      sku: r.sku,
      quantity: Number(r.quantity),
    })),
    total,
  }
}

// CSV

export type CsvColumn<T> = { header: string; value: (row: T) => unknown }

// A spreadsheet runs a cell that starts with one of these as a formula (CSV injection): text values get a leading '
const FORMULA = /^[=+\-@\t\r]/

function csvCell(value: unknown) {
  if (value == null) return ''
  let text = String(value)
  // Numbers are written as they are (a negative amount stays a number); text from shoppers is guarded
  if (typeof value !== 'number' && typeof value !== 'bigint' && FORMULA.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** RFC 4180 CSV: a header line, then one line per row, CRLF line ends, fields quoted when needed */
export function toCsv<T>(rows: readonly T[], columns: readonly CsvColumn<T>[]) {
  return [columns.map((c) => csvCell(c.header)), ...rows.map((row) => columns.map((c) => csvCell(c.value(row))))]
    .map((cells) => cells.join(','))
    .join('\r\n')
}

/** Minor units as a plain decimal amount for spreadsheets: 123456 → "1234.56" (USD), 500 → "500" (JPY) */
export function csvMoney(minor: number, digits: number) {
  return digits === 0 ? String(minor) : (minor / 10 ** digits).toFixed(digits)
}

export const REPORTS = ['salesByDay', 'salesByProduct', 'salesByCollection', 'topCustomers', 'lowStock'] as const
export type ReportName = (typeof REPORTS)[number]

/** Rows a CSV export holds at most (lists on screen are paged by MAX_PAGE) */
export const CSV_MAX_ROWS = 10_000

type CsvInput = { range: ReportRange; threshold: number; currency: string; digits: number }

/** The report as a CSV file: its name and contents */
export async function reportCsv(shopId: string, report: ReportName, input: CsvInput, conn: Conn) {
  const { range, currency, digits } = input
  const everything = { limit: CSV_MAX_ROWS, offset: 0 }
  const m = (header: string) => `${header} (${currency})`
  const money = (cents: number) => csvMoney(cents, digits)
  const period = `${range.from}_${range.to}`
  switch (report) {
    case 'salesByDay': {
      const { days } = await salesByDay(shopId, range, conn)
      return {
        filename: `sales-by-day_${period}.csv`,
        csv: toCsv(days, [
          { header: 'Date', value: (d) => d.date },
          { header: 'Orders', value: (d) => d.orders },
          { header: m('Gross sales'), value: (d) => money(d.grossSalesCents) },
          { header: m('Discounts'), value: (d) => money(d.discountsCents) },
          { header: m('Refunds'), value: (d) => money(d.refundsCents) },
          { header: m('Net sales'), value: (d) => money(d.netSalesCents) },
          { header: m('Shipping'), value: (d) => money(d.shippingCents) },
          { header: m('Tax'), value: (d) => money(d.taxCents) },
          { header: m('Total sales'), value: (d) => money(d.totalSalesCents) },
        ]),
      }
    }
    case 'salesByProduct': {
      const { items } = await salesByProduct(shopId, range, everything, conn)
      return {
        filename: `sales-by-product_${period}.csv`,
        csv: toCsv(items, [
          { header: 'Product', value: (r) => r.title },
          { header: 'Quantity', value: (r) => r.quantity },
          { header: 'Orders', value: (r) => r.orders },
          { header: m('Sales'), value: (r) => money(r.salesCents) },
        ]),
      }
    }
    case 'salesByCollection': {
      const { items } = await salesByCollection(shopId, range, everything, conn)
      return {
        filename: `sales-by-collection_${period}.csv`,
        csv: toCsv(items, [
          { header: 'Collection', value: (r) => r.title },
          { header: 'Quantity', value: (r) => r.quantity },
          { header: 'Orders', value: (r) => r.orders },
          { header: m('Sales'), value: (r) => money(r.salesCents) },
        ]),
      }
    }
    case 'topCustomers': {
      const { items } = await topCustomers(shopId, range, everything, conn)
      return {
        filename: `top-customers_${period}.csv`,
        csv: toCsv(items, [
          { header: 'Name', value: (r) => r.name },
          { header: 'Email', value: (r) => r.email },
          { header: 'Orders', value: (r) => r.orders },
          { header: m('Spent'), value: (r) => money(r.spentCents) },
          { header: 'Last order', value: (r) => r.lastOrderAt },
        ]),
      }
    }
    case 'lowStock': {
      const { items } = await lowStock(shopId, { threshold: input.threshold }, everything, conn)
      return {
        filename: `low-stock_${new Date().toISOString().slice(0, 10)}.csv`,
        csv: toCsv(items, [
          { header: 'Product', value: (r) => r.productTitle },
          { header: 'Variant', value: (r) => r.variantTitle },
          { header: 'SKU', value: (r) => r.sku },
          { header: 'Inventory', value: (r) => r.quantity },
        ]),
      }
    }
  }
}
