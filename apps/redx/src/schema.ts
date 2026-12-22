import { courierTables } from '@shopnex/courier-kit/schema'

export const SCHEMA = 'app_redx'
export const tables = courierTables(SCHEMA)
export const { consignments, events, hooks } = tables
