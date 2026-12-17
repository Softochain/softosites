import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

/** Shown instead of an ecommerce page (orders, products, ...) while the shop has ecommerce switched off */
export function EcommerceOff() {
  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader>
        <CardTitle>Ecommerce is turned off for this site</CardTitle>
        <CardDescription>
          Products, orders, customers, payments and shipping are hidden. Nothing was deleted: turn ecommerce on again and
          everything comes back.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button render={<Link to="/admin/settings/features" />}>Open Features</Button>
      </CardContent>
    </Card>
  )
}
