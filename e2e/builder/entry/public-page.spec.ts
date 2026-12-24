// softochain.com/ai-website-builder, the public AI builder page (mock mode): reachable from the main menu without
// logging in; a visitor types freely, and submitting asks them to log in or sign up while the prompt is kept (browser
// + server draft, no AI); back from login the page takes the prompt and opens the chat builder (SSO target "ai").
import { expect, test } from '@playwright/test'

const shot = (name: string, project: string) => `builder/screenshots/${project}-public-${name}.png`
async function open(page: import('@playwright/test').Page, url: string) {
  for (let i = 0; i < 3; i++) {
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 })
      break
    } catch (e) {
      if (i === 2) throw e
    }
  }
  await page.locator('[data-name="ai-builder-prompt"][data-ready="true"]').waitFor({ timeout: 60_000 })
}
const PROMPT = 'আমি হাতে বোনা জামদানি শাড়ি বিক্রি করি। একটা অনলাইন শপ বানাও।'

test('SEO: title, description, canonical and WebApplication + FAQ schema', async ({ page }) => {
  await open(page, '/ai-website-builder?guest=1')
  await expect(page).toHaveTitle(/AI Website Builder/)
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Bangla or English/)
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://softochain.com/ai-website-builder')
  const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).join('\n')
  expect(ld).toContain('"WebApplication"')
  expect(ld).toContain('"FAQPage"')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})

test('menu → public page → prompt → login gate keeps the prompt → after login it builds and opens the chat builder', async ({ page }, info) => {
  // From the home page menu, logged out
  await page.goto('/?guest=1', { waitUntil: 'networkidle', timeout: 90_000 })
  if ((page.viewportSize()?.width ?? 1440) >= 1024) {
    await expect(page.getByTestId('nav-ai-builder')).toHaveAttribute('href', '/ai-website-builder')
    await page.getByTestId('nav-ai-builder').click()
    await expect(page).toHaveURL(/\/ai-website-builder/)
    await page.locator('[data-name="ai-builder-prompt"][data-ready="true"]').waitFor({ timeout: 60_000 })
  } else {
    await open(page, '/ai-website-builder?guest=1')
  }

  // A chip fills the box; the visitor can type freely
  await page.getByRole('button', { name: 'Restaurant in Dhaka' }).click()
  await expect(page.getByLabel('Describe your business')).toHaveValue(/Dhanmondi/)
  await page.getByLabel('Describe your business').fill(PROMPT)
  await page.screenshot({ path: shot('01-page', info.project.name) })

  // Submit → login gate, prompt kept in the browser and as a server draft
  await page.getByRole('button', { name: 'Build my website' }).click()
  const gate = page.locator('[data-name="ai-builder-gate"]')
  await expect(gate).toBeVisible()
  await expect(gate.getByTestId('gate-prompt')).toHaveText(PROMPT)
  await expect(gate.getByRole('link', { name: /Create account/ })).toHaveAttribute('href', /\/register\?next=%2Fai-website-builder%3Fresume%3D1/)
  await expect(gate.getByRole('link', { name: /Log in/ })).toHaveAttribute('href', /\/login\?next=%2Fai-website-builder%3Fresume%3D1/)
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('sc_ai_builder_draft') ?? 'null'))
  expect(kept.prompt).toBe(PROMPT)
  expect(kept.kind).toBe('store')
  expect(kept.language).toBe('bn')
  expect(kept.token).toMatch(/^[0-9a-f]{48}$/)
  await page.screenshot({ path: shot('02-login-gate', info.project.name) })

  // Reloading the page (or closing the gate) never loses the text
  await open(page, '/ai-website-builder')
  await expect(page.getByLabel('Describe your business')).toHaveValue(PROMPT)

  // Back from login (next=/ai-website-builder?resume=1): builds from the kept prompt and opens the chat builder
  await page.goto('/ai-website-builder?resume=1&guest=0')
  await page.waitForURL(/#mock-sso-ai$/, { timeout: 30_000 })
  const after = await page.evaluate(() => localStorage.getItem('sc_ai_builder_draft'))
  expect(after).toBeNull()
})

test('a signed-in customer builds straight away, with no gate', async ({ page }) => {
  await open(page, '/ai-website-builder?guest=0')
  await page.getByLabel('Describe your business').fill('A bakery in Gulshan with online orders')
  await page.getByRole('button', { name: 'Build my website' }).click()
  await page.waitForURL(/#mock-sso-ai$/, { timeout: 30_000 })
})

test('too short: a plain message, no gate', async ({ page }) => {
  await open(page, '/ai-website-builder?guest=1')
  await page.getByLabel('Describe your business').fill('a')
  await page.getByRole('button', { name: 'Build my website' }).click()
  await expect(page.getByRole('alert')).toContainText('describe your business')
  await expect(page.locator('[data-name="ai-builder-gate"]')).toHaveCount(0)
})
