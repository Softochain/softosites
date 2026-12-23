import type { APIRoute } from 'astro'

// Every theme's cart is a drawer (Storefront API, in the browser), so /cart is the home page with the drawer open:
// @shopnex/storefront-sdk/cart opens it on ?cart=open. Not cached (core/page-cache skips /cart).
export const GET: APIRoute = ({ redirect }) => redirect('/?cart=open', 302)
