// The platform line at the very end of every storefront page: "Powered by SoftoSites by SoftoChain", linking to
// softochain.com. One small centred line in the theme's own text colour (inherited, at reduced opacity), so it fits any
// theme. Configured on the server: PLATFORM_POWERED_BY (empty or "off" hides it) and PLATFORM_URL (https only).

const esc = (value: string) => value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

export function poweredByHtml(env: Record<string, string | undefined> = process.env): string {
  const raw = env.PLATFORM_POWERED_BY
  const name = (raw === undefined ? 'SoftoSites by SoftoChain' : raw.trim()).slice(0, 80)
  if (!name || name.toLowerCase() === 'off') return ''
  let url = 'https://softochain.com'
  try {
    const u = env.PLATFORM_URL?.trim()
    if (u && new URL(u).protocol === 'https:') url = u
  } catch {
    /* keep the default */
  }
  return (
    `<p data-platform="powered-by" style="margin:0;padding:12px 16px 20px;text-align:center;font-size:12px;line-height:1.4;opacity:.7">` +
    `Powered by <a href="${esc(url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">${esc(name)}</a></p>`
  )
}

/** The page with the platform line before its last </body> (or at the end when there is none) */
export function withPoweredBy(html: string, line = poweredByHtml()): string {
  if (!line) return html
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at < 0 ? html + line : html.slice(0, at) + line + html.slice(at)
}
