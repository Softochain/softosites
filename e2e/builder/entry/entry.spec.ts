// softochain.com client dashboard → Websites → "Build with AI": the button on a site card and on the site page asks
// FOSSBilling for a sign-in link with target "ai" (→ /admin/builder) and opens it in a new tab; "Visual editor" still
// asks for "builder". With popups blocked the link opens in the same tab. Mock mode: the link is about:blank#mock-sso-<target>.
import { expect, test, type Page } from '@playwright/test'

const shot = (name: string, project: string) => `builder/screenshots/${project}-entry-${name}.png`

async function popupFrom(page: Page, click: () => Promise<void>) {
  const [popup] = await Promise.all([page.waitForEvent('popup'), click()])
  await popup.waitForURL(/mock-sso-/, { timeout: 15_000 })
  return popup.url()
}

test('Websites list: each site card has "Build with AI", which opens the AI builder sign-in link', async ({ page }, info) => {
  await page.goto('/client/sites?sites=on')
  const card = page.locator('[data-name="site-card"]', { hasText: 'রঙ বাজার' })
  await expect(card.getByTestId('card-build-with-ai')).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: shot('01-websites', info.project.name), fullPage: false })
  expect(await popupFrom(page, () => card.getByTestId('card-build-with-ai').click())).toContain('#mock-sso-ai')
  // A suspended site has no builder button
  await expect(page.locator('[data-name="site-card"]', { hasText: /suspended|স্থগিত/i }).getByTestId('card-build-with-ai')).toHaveCount(0)
})

test('Site page: "Build with AI" is the main action; "Visual editor" still opens the theme editor', async ({ page }, info) => {
  await page.goto('/client/sites/101?sites=on')
  const ai = page.getByTestId('build-with-ai')
  await expect(ai).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: shot('02-site-page', info.project.name) })
  expect(await popupFrom(page, () => ai.click())).toContain('#mock-sso-ai')
  const visual = page.getByRole('button', { name: /Visual editor|ভিজ্যুয়াল এডিটর/ })
  expect(await popupFrom(page, () => visual.click())).toContain('#mock-sso-builder')
})

test('popup blocked: "Build with AI" opens the sign-in link in the same tab instead', async ({ page }) => {
  await page.addInitScript(() => {
    window.open = () => null
  })
  await page.goto('/client/sites?sites=on')
  const button = page.locator('[data-name="site-card"]', { hasText: 'রঙ বাজার' }).getByTestId('card-build-with-ai')
  await expect(button).toBeVisible({ timeout: 30_000 })
  await button.click()
  await page.waitForURL(/#mock-sso-ai$/, { timeout: 15_000 })
})
