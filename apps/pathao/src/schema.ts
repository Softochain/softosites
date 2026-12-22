import { courierTables } from '@shopnex/courier-kit/schema'

export const SCHEMA = 'app_pathao'
export const tables = courierTables(SCHEMA)
export const { consignments, events, hooks } = tables
