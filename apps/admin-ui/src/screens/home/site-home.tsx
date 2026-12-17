import { Link } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

/** Home of a site with ecommerce switched off: no sales to chart, so the shortcuts to what the site has */
export function SiteHome() {
  return (
    <div className="space-y-6">
      <PageHeader title="Home" />
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Pages</CardTitle>
            <CardDescription>Write and edit the pages of your site.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" render={<Link to="/admin/online-store/pages" />}>
              Open pages
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Design</CardTitle>
            <CardDescription>Change the theme, colours and layout.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" render={<Link to="/admin/online-store" />}>
              Open the editor
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sell online</CardTitle>
            <CardDescription>Add products, a cart and checkout to this site.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" render={<Link to="/admin/settings/features" />}>
              Turn on ecommerce
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
