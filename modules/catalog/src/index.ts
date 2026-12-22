export * as productService from './products'
export * as collectionService from './collections'
export * as variantService from './variants'
export type {
  Facets,
  FilterOptions,
  ImageInput,
  ListOptions,
  ProductInput,
  ProductSortKey,
  ProductWithDetails,
} from './products'
export type { CollectionInput } from './collections'
export * as autoCollections from './auto-collections'
export * as productCsv from './csv-service'
export { SHOPIFY_COLUMNS } from './csv'
export type { ImportResult } from './csv-service'
export type { BulkRow, LowStockItem } from './variants'
export { INVENTORY_POLICIES, LOW_STOCK_DEFAULT, RULE_FIELDS, RULE_OPERATORS } from './catalog.schema'
export type { CollectionRules, InventoryPolicy, RuleField, RuleOperator } from './catalog.schema'
export type {
  OptionDetail,
  OptionInput,
  OptionValueDetail,
  VariantDetail,
  VariantInput,
  VariantsInput,
} from './variants'
export { DEFAULT_VARIANT_TITLE } from './variants'
export { escapeHtml, htmlToText, sanitizeHtml } from './html'
export { seedSampleProducts } from './sample'
export { CatalogError, type CatalogErrorCode } from './catalog.errors'
export { SLUG_PATTERN, slugify } from './slug'
export { PRODUCT_STATUSES } from '@shopnex/catalog/schema'
export type { NewProduct, Product, ProductStatus, ProductVariant } from '@shopnex/catalog/schema'
export type { Collection } from './catalog.schema'
