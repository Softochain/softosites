// /blog/rss.xml: the blog's newest posts as an RSS 2.0 feed (core/blog), every address absolute
import type { APIRoute } from 'astro'
import { ORPCError } from '@shopnex/storefront-sdk'
import { rssFeed } from '../../core/blog'
import { publicOrigin, shopnex } from '../../core/shopnex'

const FEED_SIZE = 50

export const GET: APIRoute = async ({ url }) => {
  let shop, list
  try {
    ;[shop, list] = await Promise.all([shopnex.shop.get(), shopnex.articles.list({ first: FEED_SIZE })])
  } catch (error) {
    // Multi-tenant: a host no shop is served on has no feed
    if (error instanceof ORPCError && error.code === 'NOT_FOUND') return new Response('Not found', { status: 404 })
    throw error
  }
  const body = rssFeed({
    origin: publicOrigin(url),
    title: shop.name,
    description: shop.seo.description,
    language: shop.languageCode,
    articles: list.nodes,
  })
  return new Response(body, {
    headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  })
}
