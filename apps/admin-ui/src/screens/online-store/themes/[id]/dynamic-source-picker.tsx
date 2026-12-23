// "Connect dynamic source", as in Shopify's editor: a text, link or image setting reads the page's data instead of a
// typed value (the product's title, the collection's image, a product custom field, the store name). The value saved
// is `{{ product.title }}`; the storefront and the preview fill it in for each item.
import { useQuery } from '@tanstack/react-query'
import { DatabaseIcon, UnlinkIcon } from 'lucide-react'
import {
  DYNAMIC_SOURCE_CUSTOM_FIELDS,
  canConnectCustomFields,
  dynamicSourceLabel,
  dynamicSourceValue,
  dynamicSourcesFor,
  parseDynamicSource,
  type ThemeTemplateBase,
} from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { orpc } from '@/lib/orpc'

/** The button that connects a field; nothing when the page has no source for this field type */
export function DynamicSourceButton({
  fieldType,
  base,
  onConnect,
}: {
  fieldType: string
  /** The open page's template base (product, collection, page), or null for pages without an item */
  base: ThemeTemplateBase | null
  onConnect: (value: string) => void
}) {
  const options = dynamicSourcesFor(fieldType, base)
  const customFields = canConnectCustomFields(fieldType, base)
  const { data: definitions = [] } = useQuery({
    ...orpc.admin.customFields.list.queryOptions({ input: { resource: 'product' } }),
    enabled: customFields,
  })
  // Only fields shown on the storefront reach themes
  const storefrontFields = customFields ? definitions.filter((d) => d.storefront) : []
  if (!options.length && !storefrontFields.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Connect dynamic source"
            title="Connect dynamic source"
            className="text-muted-foreground"
          />
        }
      >
        <DatabaseIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Connect dynamic source</DropdownMenuLabel>
          {options.map((o) => (
            <DropdownMenuItem key={o.key} onClick={() => onConnect(dynamicSourceValue(o))}>
              {o.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {storefrontFields.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Product custom fields</DropdownMenuLabel>
              {storefrontFields.map((d) => (
                <DropdownMenuItem
                  key={d.key}
                  onClick={() =>
                    onConnect(dynamicSourceValue({ root: 'product', path: [DYNAMIC_SOURCE_CUSTOM_FIELDS, d.key] }))
                  }
                >
                  {d.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A connected field shows what it reads instead of an input, and a way back to a typed value */
export function ConnectedSource({
  id,
  value,
  base,
  onDisconnect,
}: {
  id: string
  value: string
  base: ThemeTemplateBase | null
  onDisconnect: () => void
}) {
  const source = parseDynamicSource(value)!
  // A source of another kind of page (a product field on the home page) has nothing to read here
  const empty = source.root !== 'shop' && source.root !== base
  return (
    <div
      id={id}
      className="flex min-h-8 items-center gap-2 rounded-md border border-dashed border-primary/50 bg-primary/5 px-2.5 py-1.5 text-sm"
    >
      <DatabaseIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {dynamicSourceLabel(source)}
        {empty && <span className="ml-1 text-xs text-muted-foreground">(empty on this page)</span>}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={onDisconnect}
        aria-label="Disconnect dynamic source"
        title="Disconnect dynamic source"
      >
        <UnlinkIcon />
      </Button>
    </div>
  )
}
