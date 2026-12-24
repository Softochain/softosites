// An unpaid site is a public preview: banner with days left and a share link, edits show at once, Publish opens the plan
// choice (checkout) instead of going live, no way into the admin dashboard; light and dark look right; Bangla too.
import { expect, test, type Page } from '@playwright/test'

const shot = (name: string, project: string) => `builder/screenshots/${project}-preview-${name}.png`
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024

async function start(page: Page, request: import('@playwright/test').APIRequestContext, q = 'paid=0') {
  await request.get(`/__reset?${q}`)
  await page.goto('/')
  await expect(page.locator('[data-name="ai-builder"]')).toBeVisible()
}
async function build(page: Page, text: string, placeholder = 'Describe your business, or ask for a change…') {
  if (isPhone(page)) await page.getByRole('tab', { name: /Chat|চ্যাট/ }).click()
  await page.getByLabel(placeholder).fill(text)
  await page.getByRole('button', { name: /Send|পাঠান/ }).click()
  await expect(page.getByRole('button', { name: /Send|পাঠান/ }).locator('svg.animate-spin')).toHaveCount(0, { timeout: 20_000 })
}

test('preview: banner, days left, share link, no admin link, Publish asks for a plan', async ({ page, request }, info) => {
  await start(page, request)
  const banner = page.locator('[data-name="preview-banner"]')
  await expect(banner).toContainText('Preview')
  await expect(banner).toContainText('7 days left')
  await expect(banner).toContainText('not indexed')
  await expect(page.getByRole('link', { name: 'Back to admin' })).toHaveCount(0)
  await build(page, 'A jamdani sari shop in Tangail')
  await build(page, 'make the header green')
  await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
  await page.screenshot({ path: shot('01-banner-light', info.project.name) })
  await page.getByRole('button', { name: 'Publish' }).click()
  const sheet = page.locator('[data-name="plan-sheet"]')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('plan-checkout')).toHaveAttribute('href', /checkout\?sites_project_id=10088/)
  await page.screenshot({ path: shot('02-plan-choice', info.project.name) })
})

test('ending soon warns; dark mode toggle works and is remembered', async ({ page, request }, info) => {
  await start(page, request, 'paid=0&days=1')
  await expect(page.locator('[data-name="preview-banner"]')).toContainText('1 day left')
  await expect(page.locator('[data-name="preview-banner"]')).toContainText('ends soon')
  await page.getByTestId('theme-toggle').click()
  await expect(page.locator('html')).toHaveClass(/dark|light/)
  const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
  await page.screenshot({ path: shot(dark ? '03-warn-dark' : '03-warn-light', info.project.name) })
  await page.reload()
  await expect(page.locator('[data-name="ai-builder"]')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(dark)
  if (!dark) await page.getByTestId('theme-toggle').click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.screenshot({ path: shot('04-dark', info.project.name) })
})

test('paid site: the dashboard link is back, no preview banner', async ({ page, request }) => {
  await start(page, request, 'paid=1')
  await expect(page.locator('[data-name="preview-banner"]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Back to admin' })).toBeVisible()
})
