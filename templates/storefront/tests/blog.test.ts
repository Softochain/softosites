// The blog: its RSS feed, the Article structured data, the drops the themes read, and each theme's blog and
// article templates rendered from their real files.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import type { Article, BlogCategory, Shop } from '@shopnex/storefront-sdk'
import { ArticleDrop, articleData, blogObject, rssFeed, type ArticlePage, type BlogPage } from '../src/core/blog'
import { createLiquid } from '../src/core/liquid'
import { seoTags } from '../src/core/seo'

const article = (over: Partial<Article> = {}): Article => ({
  id: 'a1',
  handle: 'spring-care',
  title: 'Spring care & <cleaning>',
  body: '<p>Wipe it <strong>gently</strong>.</p>',
  excerpt: 'How to look after it',
  image: { url: '/media/spring.png', altText: 'A bench', width: null, height: null } as Article['image'],
  authorName: 'Rina Akter',
  tags: ['care', 'how to'],
  category: { id: 'c1', handle: 'guides', title: 'Guides' },
  seo: { title: null, description: null },
  publishedAt: '2026-03-02T10:00:00.000Z',
  createdAt: '2026-03-01T09:00:00.000Z',
  updatedAt: '2026-03-04T12:00:00.000Z',
  ...over,
})

const category: BlogCategory = {
  id: 'c1',
  handle: 'guides',
  title: 'Guides',
  description: 'Care guides',
  seo: { title: null, description: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const OPEN = '<script type="application/ld+json">'
const CLOSE = '</script>'
const jsonLds = (tags: string[]) =>
  tags.filter((t) => t.startsWith(OPEN)).map((t) => JSON.parse(t.slice(OPEN.length, -CLOSE.length)))

describe('rssFeed', () => {
  const feed = rssFeed({
    origin: 'https://shop.test',
    title: 'Demo & Co',
    description: 'News',
    language: 'en',
    articles: [
      article(),
      article({
        id: 'a2',
        handle: 'older',
        title: 'Older',
        publishedAt: '2026-01-05T08:00:00.000Z',
        image: null,
        authorName: null,
        excerpt: '',
        category: null,
        tags: [],
      }),
    ],
  })

  test('is RSS 2.0 with the channel, a self link and the newest post’s date', () => {
    assert.match(feed, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rss version="2.0"/)
    assert.match(feed, /<title>Demo &amp; Co<\/title>/)
    assert.match(feed, /<link>https:\/\/shop\.test\/blog<\/link>/)
    assert.match(feed, /<description>News<\/description>/)
    assert.match(
      feed,
      /<atom:link href="https:\/\/shop\.test\/blog\/rss\.xml" rel="self" type="application\/rss\+xml"\/>/,
    )
    assert.match(feed, /<language>en<\/language>/)
    assert.match(feed, /<lastBuildDate>Mon, 02 Mar 2026 10:00:00 GMT<\/lastBuildDate>/)
  })

  test('an item per post in order, with absolute links, escaped text, author, categories and image', () => {
    const items = feed.split('<item>').slice(1)
    assert.equal(items.length, 2)
    const [first, second] = items as [string, string]
    assert.match(first, /<title>Spring care &amp; &lt;cleaning&gt;<\/title>/)
    assert.match(first, /<link>https:\/\/shop\.test\/blog\/spring-care<\/link>/)
    assert.match(first, /<guid isPermaLink="true">https:\/\/shop\.test\/blog\/spring-care<\/guid>/)
    assert.match(first, /<pubDate>Mon, 02 Mar 2026 10:00:00 GMT<\/pubDate>/)
    assert.match(first, /<description>How to look after it<\/description>/)
    assert.match(first, /<dc:creator>Rina Akter<\/dc:creator>/)
    assert.match(first, /<category>Guides<\/category><category>care<\/category><category>how to<\/category>/)
    assert.match(first, /<enclosure url="https:\/\/shop\.test\/media\/spring\.png" type="image\/png" length="0"\/>/)
    assert.match(second, /<link>https:\/\/shop\.test\/blog\/older<\/link>/)
    assert.doesNotMatch(second, /<description>|<dc:creator>|<category>|<enclosure/)
  })

  test('an empty blog is still a valid channel, described by its title', () => {
    const empty = rssFeed({ origin: 'https://shop.test', title: 'Demo', articles: [] })
    assert.match(empty, /<description>Demo<\/description>/)
    assert.doesNotMatch(empty, /<item>|<lastBuildDate>|<language>/)
  })
})

describe('articleData', () => {
  const options = {
    canonical: 'https://shop.test/blog/spring-care',
    origin: 'https://shop.test',
    shopName: 'Demo',
    logo: '/logo.png',
  }

  test('a BlogPosting with headline, dates, author, absolute image and the shop as publisher', () => {
    const data = articleData(article(), options)
    assert.equal(data['@type'], 'BlogPosting')
    assert.equal(data.headline, 'Spring care & <cleaning>')
    assert.equal(data.datePublished, '2026-03-02T10:00:00.000Z')
    assert.equal(data.dateModified, '2026-03-04T12:00:00.000Z')
    assert.deepEqual(data.author, { '@type': 'Person', name: 'Rina Akter' })
    assert.deepEqual(data.image, ['https://shop.test/media/spring.png'])
    assert.deepEqual(data.publisher, {
      '@type': 'Organization',
      name: 'Demo',
      url: 'https://shop.test/',
      logo: { '@type': 'ImageObject', url: 'https://shop.test/logo.png' },
    })
    assert.deepEqual(data.mainEntityOfPage, { '@type': 'WebPage', '@id': options.canonical })
    assert.equal(data.description, 'How to look after it')
    assert.equal(data.keywords, 'care, how to')
    assert.equal(data.articleSection, 'Guides')
  })

  test('without an author the shop wrote it; long titles are cut to 110 characters; the SEO description wins', () => {
    const data = articleData(
      article({ authorName: null, title: 'x'.repeat(150), image: null, seo: { title: null, description: 'SEO text' } }),
      { ...options, logo: null },
    )
    assert.deepEqual(data.author, { '@type': 'Organization', name: 'Demo', url: 'https://shop.test/' })
    assert.equal(data.headline.length, 110)
    assert.equal(data.image, undefined)
    assert.equal(data.publisher.logo, undefined)
    assert.equal(data.description, 'SEO text')
  })
})

describe('seoTags for a post', () => {
  const page: ArticlePage = { template: 'article', article: article(), categories: [category] }
  const shop = { name: 'Demo' } as Shop
  const tags = seoTags(page, new URL('https://shop.test/blog/spring-care?utm=x'), shop, false)

  test('canonical without the query, og:type article, and the article meta tags', () => {
    assert.ok(tags.includes('<link rel="canonical" href="https://shop.test/blog/spring-care">'), tags.join('\n'))
    assert.ok(tags.includes('<meta property="og:type" content="article">'))
    assert.ok(tags.includes('<meta property="article:published_time" content="2026-03-02T10:00:00.000Z">'))
    assert.ok(tags.includes('<meta property="article:tag" content="how to">'))
  })

  test('BlogPosting and a Home › Blog › Guides › post breadcrumb', () => {
    const data = jsonLds(tags)
    const posting = data.find((d) => d['@type'] === 'BlogPosting')
    assert.equal(posting.publisher.name, 'Demo')
    assert.equal(posting.url, 'https://shop.test/blog/spring-care')
    const crumbs = data.find((d) => d['@type'] === 'BreadcrumbList')
    assert.deepEqual(
      crumbs.itemListElement.map((i: { name: string }) => i.name),
      ['Home', 'Blog', 'Guides', 'Spring care & <cleaning>'],
    )
  })
})

describe('drops', () => {
  test('article: Shopify’s fields, links for the tags and the category', () => {
    const drop = new ArticleDrop(article())
    assert.equal(drop.url, '/blog/spring-care')
    assert.equal(drop.author, 'Rina Akter')
    assert.equal(drop.published_at, '2026-03-02T10:00:00.000Z')
    assert.equal(String(drop.content), '<p>Wipe it <strong>gently</strong>.</p>')
    assert.deepEqual(drop.tag_links, [
      { title: 'care', url: '/blog/tag/care' },
      { title: 'how to', url: '/blog/tag/how%20to' },
    ])
    assert.deepEqual(drop.category, { id: 'c1', handle: 'guides', title: 'Guides', url: '/blog/category/guides' })
    assert.equal(new ArticleDrop(article({ authorName: null })).author, '')
  })

  test('blog: the category’s title and links when narrowed to one, the blog’s otherwise', () => {
    const page = (over: Partial<BlogPage>): BlogPage => ({
      template: 'blog',
      articles: [article()],
      pageInfo: { hasNextPage: false, endCursor: null } as BlogPage['pageInfo'],
      categories: [category],
      category: null,
      tag: null,
      ...over,
    })
    const all = blogObject(page({}), 'Blog')
    assert.equal(all.title, 'Blog')
    assert.equal(all.url, '/blog')
    assert.equal(all.rss_url, '/blog/rss.xml')
    assert.equal(all.articles_count, 1)
    assert.equal(all.categories[0]?.active, false)
    const guides = blogObject(page({ category }), 'Blog')
    assert.equal(guides.title, 'Guides')
    assert.equal(guides.url, '/blog/category/guides')
    assert.equal(guides.categories[0]?.active, true)
    const tagged = blogObject(page({ tag: 'care' }), 'Blog')
    assert.equal(tagged.url, '/blog/tag/care')
    assert.equal(tagged.current_tag, 'care')
  })
})

describe('the themes’ blog and article templates', () => {
  const themes = ['hydrogen', 'ks-bootshop', 'maison', 'shopco', 'storeplate']
  const blogPage: BlogPage = {
    template: 'blog',
    articles: [article()],
    pageInfo: { hasNextPage: true, endCursor: 'abc' } as BlogPage['pageInfo'],
    categories: [category],
    category: null,
    tag: null,
  }
  const articlePage: ArticlePage = { template: 'article', article: article(), categories: [category] }

  for (const theme of themes) {
    const dir = fileURLToPath(new URL(`../themes/${theme}`, import.meta.url))
    const globals = { shop: { name: 'Demo' }, settings: {}, collections: [], linklists: {} }

    test(`${theme}: the blog lists the posts with their links, the categories, paging and the feed`, async () => {
      const liquid = createLiquid(theme, dir)
      const html: string = await liquid.renderFile(
        'templates/blog',
        {
          blog: blogObject(blogPage, 'Blog'),
          paginate: { next: { url: '/blog?after=abc' }, first: null },
        },
        { globals },
      )
      assert.match(html, /href="\/blog\/spring-care"/)
      assert.match(html, /Spring care &amp; &lt;cleaning&gt;/)
      assert.match(html, /March 2, 2026/)
      assert.match(html, /href="\/blog\/category\/guides"/)
      assert.match(html, /href="\/blog\?after=abc"/)
      assert.match(html, /href="\/blog\/rss\.xml"/)
      assert.match(html, /Older posts/)
      assert.doesNotMatch(html, /translation missing/)
    })

    test(`${theme}: an article shows its content, author, date and tags`, async () => {
      const liquid = createLiquid(theme, dir)
      const html: string = await liquid.renderFile(
        'templates/article',
        {
          article: new ArticleDrop(articlePage.article),
          blog: blogObject(articlePage, 'Blog'),
        },
        { globals },
      )
      assert.match(html, /<p>Wipe it <strong>gently<\/strong>\.<\/p>/)
      assert.match(html, /By Rina Akter/)
      assert.match(html, /datetime="2026-03-02T10:00:00.000Z"/)
      assert.match(html, /href="\/blog\/tag\/how%20to"/)
      assert.match(html, /href="\/blog"/)
      assert.doesNotMatch(html, /translation missing/)
    })
  }
})
