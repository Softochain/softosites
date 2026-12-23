// The platform line in a landing page footer: "Powered by SoftoSites by SoftoChain", linking to softochain.com (same as
// the storefront's, templates/storefront/src/core/powered-by.ts). PLATFORM_POWERED_BY (empty or "off" hides it) and
// PLATFORM_URL (https only) configure it.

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
    `<p data-platform="powered-by" style="margin:8px 0 0;font-size:12px;line-height:1.4;opacity:.85">` +
    `Powered by <a href="${esc(url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">${esc(name)}</a></p>`
  )
}
