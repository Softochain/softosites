// What makes a theme's page load fast and feel like an app, added by the storefront so every theme gets it:
//
// - images: the first image in <main> (the likely LCP: a hero or the product photo) is fetched first
//   (fetchpriority=high, never lazy); every later image waits until it is near the screen (loading=lazy) and decodes off
//   the main thread. Images of the shop's own files (/api/files/, resized by ShopNex) get a srcset, so a phone downloads a
//   phone-sized copy. A theme that already says loading / fetchpriority / srcset on an <img> is left alone.
// - navigation: links are fetched before the click (Speculation Rules: on hover / touch start, or as they come into view
//   on mobile), and the new page fades in (cross-document View Transitions). Both are plain HTML: without JavaScript or in
//   an older browser, links are just links. Personal pages (cart, checkout, account) and the API are never fetched early.
//   Nothing of this in the theme editor's preview.

/** Widths ShopNex is asked for in a srcset (CSS px × density); a copy is never enlarged, so capping is only a saving */
export const SRCSET_WIDTHS = [360, 540, 720, 960, 1200, 1600, 2000]

const IMG = /<img\b[^>]*>/gi
const hasAttr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=`, 'i').test(tag)
const attrValue = (tag: string, name: string) =>
  tag
    .match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
    ?.slice(1)
    .find((v) => v !== undefined)
const addAttrs = (tag: string, attrs: string) =>
  tag.replace(/\s*(\/?)>$/, (_m, slash: string) => ` ${attrs}${slash ? ' /' : ''}>`)

/** srcset for an image on ShopNex's files (…/api/files/…?width=N), up to the width the theme asked for; null otherwise */
export function filesSrcset(src: string): { srcset: string; sizes: string } | null {
  const decoded = src.replace(/&amp;/g, '&')
  let url: URL
  try {
    url = new URL(decoded, 'http://x')
  } catch {
    return null
  }
  if (!url.pathname.startsWith('/api/files/')) return null
  const asked = Number(url.searchParams.get('width'))
  // Without a width the theme shows the original: its size is unknown here, so leave it as it is
  if (!(asked > 0)) return null
  const widths = SRCSET_WIDTHS.filter((w) => w < asked)
  if (widths.length === 0) return null
  const absolute = /^[a-z]+:\/\//i.test(decoded) || decoded.startsWith('//')
  const at = (w: number) => {
    url.searchParams.set('width', String(w))
    const href = absolute ? url.href : `${url.pathname}${url.search}`
    return `${href.replace(/&/g, '&amp;')} ${w}w`
  }
  const srcset = [...widths.map(at), `${src} ${asked}w`].join(', ')
  // The theme asked for `asked` px: at most that wide, the full screen width on a smaller screen (phones)
  return { srcset, sizes: `(max-width: ${asked}px) 100vw, ${asked}px` }
}

/** Adds loading / fetchpriority / decoding / srcset to a page's <img> tags (see the top of this file) */
export function optimizeImages(html: string): string {
  const main = html.search(/<main\b/i)
  let seenInMain = 0
  return html.replace(IMG, (tag, offset: number) => {
    const inMain = main >= 0 && offset > main
    const lcpCandidate = inMain && seenInMain++ === 0
    const add: string[] = []
    if (!hasAttr(tag, 'loading') && !hasAttr(tag, 'fetchpriority')) {
      if (lcpCandidate) add.push('fetchpriority="high"')
      // Header images (the logo) stay eager: they are on screen at once; so is the LCP candidate
      else if (inMain) add.push('loading="lazy"')
    }
    if (!lcpCandidate && !hasAttr(tag, 'decoding')) add.push('decoding="async"')
    if (!hasAttr(tag, 'srcset')) {
      const src = attrValue(tag, 'src')
      const responsive = src ? filesSrcset(src) : null
      if (responsive) {
        add.push(`srcset="${responsive.srcset}"`)
        if (!hasAttr(tag, 'sizes')) add.push(`sizes="${responsive.sizes}"`)
      }
    }
    return add.length ? addAttrs(tag, add.join(' ')) : tag
  })
}

/** Paths never fetched before the click: they are someone's own, change state, or are not pages */
export const NO_PREFETCH = ['/account*', '/cart*', '/checkout*', '/api/*', '/admin*', '/shopnex/*', '/localization*']

export function speculationRules() {
  const where = {
    and: [
      { href_matches: '/*' },
      { not: { href_matches: NO_PREFETCH } },
      { not: { selector_matches: '[rel~="nofollow"], [target="_blank"], [download], [data-no-prefetch]' } },
    ],
  }
  return { prefetch: [{ source: 'document', where, eagerness: 'moderate' }] }
}

/**
 * Head tags for the app-like feel. The small script only runs where Speculation Rules are missing (Firefox, Safari):
 * it prefetches a link on hover or touch, once.
 */
export function navigationTags(): string[] {
  const fallback = `(()=>{if(HTMLScriptElement.supports&&HTMLScriptElement.supports('speculationrules'))return;const n=${JSON.stringify(
    NO_PREFETCH.map((p) => p.replace('*', '')),
  )},d=new Set;const f=e=>{const a=e.target.closest&&e.target.closest('a[href]');if(!a||a.origin!==location.origin||a.target==='_blank'||a.hasAttribute('download')||a.hasAttribute('data-no-prefetch')||/nofollow/.test(a.rel)||a.search.includes('shopnex_preview'))return;const p=a.pathname;if(p===location.pathname&&a.search===location.search)return;if(n.some(x=>p.startsWith(x))||d.has(a.href))return;d.add(a.href);const l=document.createElement('link');l.rel='prefetch';l.href=a.href;document.head.appendChild(l)};addEventListener('mouseover',f,{passive:true});addEventListener('touchstart',f,{passive:true})})()`
  return [
    `<script type="speculationrules">${JSON.stringify(speculationRules())}</script>`,
    `<style>@view-transition{navigation:auto}@media (prefers-reduced-motion:reduce){::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation:none!important}}</style>`,
    `<script>${fallback}</script>`,
  ]
}

/**
 * Mobile sticky "Add to cart" on product pages, for every theme: on a phone (< 768 px), while the theme's own button is
 * off screen, a bar at the bottom shows the price and a copy of that button (same classes, so the theme's look). Tapping
 * it clicks the theme's button, so the theme's own code adds the chosen variant and quantity, opens its cart and keeps
 * its cart state. The copy follows the original (label, sold out, disabled). Without JavaScript there is no bar.
 */
export function stickyAddToCartTags(): string[] {
  const css =
    '.snx-sticky-atc{position:fixed;left:0;right:0;bottom:0;z-index:40;display:flex;align-items:center;gap:12px;' +
    'padding:8px 12px calc(8px + env(safe-area-inset-bottom));background:var(--snx-sticky-bg,#fff);color:var(--snx-sticky-fg,#111);' +
    'box-shadow:0 -4px 16px rgba(0,0,0,.12);transform:translateY(110%);transition:transform .2s ease}' +
    '.snx-sticky-atc[data-shown]{transform:none}' +
    '.snx-sticky-atc__price{font-weight:600;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}' +
    '.snx-sticky-atc__btn{flex:1 1 auto;min-height:48px;margin:0!important;width:auto!important}' +
    '@media (min-width:768px){.snx-sticky-atc{display:none}}' +
    '@media (prefers-reduced-motion:reduce){.snx-sticky-atc{transition:none}}'
  const js = `(()=>{const run=()=>{if(matchMedia('(min-width:768px)').matches)return;const o=document.querySelector('[data-product-form] [data-add-to-cart],[data-product-form] [data-add-to-bag]');if(!o||!('IntersectionObserver'in window))return;const bar=document.createElement('div');bar.className='snx-sticky-atc';bar.setAttribute('role','region');bar.setAttribute('aria-label',(document.querySelector('h1')?.textContent||'').trim()||'Product');const price=document.createElement('span');price.className='snx-sticky-atc__price';const b=o.cloneNode(true);for(const a of ['data-add-to-cart','data-add-to-bag','id','form','name'])b.removeAttribute(a);b.classList.add('snx-sticky-atc__btn');b.type='button';b.tabIndex=-1;const p=document.querySelector('[data-product-form] [data-price]');const sync=()=>{price.textContent=p?p.textContent.trim():'';b.innerHTML=o.innerHTML;b.disabled=o.disabled;b.setAttribute('aria-disabled',String(!!o.disabled||o.getAttribute('aria-disabled')==='true'))};sync();new MutationObserver(sync).observe(o,{attributes:true,childList:true,subtree:true,characterData:true});if(p)new MutationObserver(sync).observe(p,{childList:true,subtree:true,characterData:true});b.addEventListener('click',e=>{e.preventDefault();o.click()});const bg=[document.body,document.documentElement].map(e=>getComputedStyle(e).backgroundColor).find(c=>c&&c!=='transparent'&&!/rgba\\(.*,\\s*0\\)$/.test(c));if(bg){bar.style.background=bg;bar.style.color=getComputedStyle(document.body).color}bar.append(price,b);document.body.append(bar);const pad=document.body.style.paddingBottom;new IntersectionObserver(([e])=>{const show=!e.isIntersecting;bar.toggleAttribute('data-shown',show);b.tabIndex=show?0:-1;bar.inert=!show;document.body.style.paddingBottom=show?(bar.offsetHeight+'px'):pad}).observe(o)};document.readyState==='loading'?document.addEventListener('DOMContentLoaded',run):run()})()`
  return [`<style>${css}</style>`, `<script>${js}</script>`]
}
