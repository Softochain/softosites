// Analytics → Reports routes, mounted under admin.analytics (see orders.router.ts). CSV exports come back as JSON
// { filename, csv } so they work the same through the RPC and the OpenAPI handlers; the admin saves `csv` as a file.
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import { currencyDigits } from '@shopnex/storefront-sdk/money'
import * as reports from './reports'
import {
  csvOutput,
  lowStockCsvInput,
  lowStockInput,
  lowStockOutput,
  reportCsvInput,
  reportListInput,
  reportRangeInput,
  salesByCollectionOutput,
  salesByDayOutput,
  salesByProductOutput,
  topCustomersOutput,
} from './reports.contract'

const { scoped } = createProcedures()
const orders = scoped('read_orders')
// Inventory levels are product data
const products = scoped('read_products')

const range = (input: { from: string; to: string; timezone: string }) => ({
  from: input.from,
  to: input.to,
  timezone: input.timezone,
})
const page = (input: { limit: number; offset: number }) => ({ limit: input.limit, offset: input.offset })

export const reportRoutes = {
  salesByDay: orders
    .route({ method: 'GET', path: '/admin/analytics/reports/sales-by-day' })
    .output(salesByDayOutput)
    .input(reportRangeInput)
    .handler(({ input, context }) => reports.salesByDay(context.shop.id, range(input), db)),

  salesByProduct: orders
    .route({ method: 'GET', path: '/admin/analytics/reports/sales-by-product' })
    .output(salesByProductOutput)
    .input(reportListInput)
    .handler(({ input, context }) => reports.salesByProduct(context.shop.id, range(input), page(input), db)),

  salesByCollection: orders
    .route({ method: 'GET', path: '/admin/analytics/reports/sales-by-collection' })
    .output(salesByCollectionOutput)
    .input(reportListInput)
    .handler(({ input, context }) => reports.salesByCollection(context.shop.id, range(input), page(input), db)),

  topCustomers: orders
    .route({ method: 'GET', path: '/admin/analytics/reports/top-customers' })
    .output(topCustomersOutput)
    .input(reportListInput)
    .handler(({ input, context }) => reports.topCustomers(context.shop.id, range(input), page(input), db)),

  lowStock: products
    .route({ method: 'GET', path: '/admin/analytics/reports/low-stock' })
    .output(lowStockOutput)
    .input(lowStockInput)
    .handler(({ input, context }) =>
      reports.lowStock(context.shop.id, { threshold: input.threshold }, page(input), db),
    ),

  reportCsv: orders
    .route({ method: 'GET', path: '/admin/analytics/reports/csv' })
    .output(csvOutput)
    .input(reportCsvInput)
    .handler(({ input, context }) =>
      reports.reportCsv(
        context.shop.id,
        input.report,
        {
          range: range(input),
          threshold: 0,
          currency: context.shop.currency,
          digits: currencyDigits(context.shop.currency),
        },
        db,
      ),
    ),

  lowStockCsv: products
    .route({ method: 'GET', path: '/admin/analytics/reports/low-stock/csv' })
    .output(csvOutput)
    .input(lowStockCsvInput)
    .handler(({ input, context }) =>
      reports.reportCsv(
        context.shop.id,
        'lowStock',
        {
          range: { from: '', to: '', timezone: 'UTC' },
          threshold: input.threshold,
          currency: context.shop.currency,
          digits: currencyDigits(context.shop.currency),
        },
        db,
      ),
    ),
}
