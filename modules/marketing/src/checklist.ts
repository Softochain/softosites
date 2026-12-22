// The SEO checklist the editor scores a page with. Pure and dependency-free, so the admin can run it as the owner types.
export type ChecklistInput = {
  title: string
  description: string
  focusKeyword?: string
  slug?: string
  canonical?: string
  noindex?: boolean
  socialImage?: string
  /** The page's main text, when the editor has it */
  body?: string
}
export type Check = { id: string; label: string; ok: boolean; hint: string; weight: number }

export function seoChecklist(input: ChecklistInput): { score: number; checks: Check[] } {
  const title = input.title.trim()
  const description = input.description.trim()
  const kw = (input.focusKeyword ?? '').trim().toLowerCase()
  const slug = (input.slug ?? '').trim()
  const checks: Check[] = [
    { id: 'title', label: 'Has a title', ok: title.length > 0, hint: 'Write a title for search results', weight: 3 },
    { id: 'title-length', label: 'Title is 30–60 characters', ok: title.length >= 30 && title.length <= 60, hint: `Now ${title.length} characters; longer titles are cut in results`, weight: 2 },
    { id: 'description', label: 'Has a meta description', ok: description.length > 0, hint: 'Write a one or two sentence summary', weight: 2 },
    { id: 'description-length', label: 'Description is 70–160 characters', ok: description.length >= 70 && description.length <= 160, hint: `Now ${description.length} characters`, weight: 1 },
    { id: 'indexable', label: 'Search engines may index it', ok: !input.noindex, hint: 'noindex is on: this page will not appear in search', weight: 3 },
    { id: 'social-image', label: 'Has a share image', ok: !!input.socialImage?.trim(), hint: 'Add a 1200×630 image for Facebook, WhatsApp and X previews', weight: 1 },
    { id: 'slug', label: 'Short, readable URL', ok: !slug || (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 60), hint: 'Lowercase words joined by hyphens, under 60 characters', weight: 1 },
    { id: 'canonical', label: 'Canonical is an absolute URL', ok: !input.canonical || /^https?:\/\//.test(input.canonical), hint: 'Use the full address, starting with https://', weight: 1 },
  ]
  if (kw) {
    checks.push(
      { id: 'kw-title', label: 'Focus keyword in the title', ok: title.toLowerCase().includes(kw), hint: `Use “${kw}” in the title`, weight: 2 },
      { id: 'kw-description', label: 'Focus keyword in the description', ok: description.toLowerCase().includes(kw), hint: `Use “${kw}” in the description`, weight: 1 },
      { id: 'kw-slug', label: 'Focus keyword in the URL', ok: !slug || slug.includes(kw.replace(/\s+/g, '-')), hint: 'Put the keyword in the URL handle', weight: 1 },
    )
    if (input.body !== undefined) checks.push({ id: 'kw-body', label: 'Focus keyword in the page text', ok: input.body.toLowerCase().includes(kw), hint: 'Mention it in the page text', weight: 1 })
  }
  const total = checks.reduce((n, c) => n + c.weight, 0)
  const got = checks.reduce((n, c) => n + (c.ok ? c.weight : 0), 0)
  return { score: Math.round((got / total) * 100), checks }
}
