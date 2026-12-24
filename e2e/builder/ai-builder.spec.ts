// The AI site builder (Lovable/ChatGPT-style chat + live preview) in a real browser, desktop and 390px phone:
// starter prompts, a streamed first build with progress steps, follow-up edits reaching the preview, undo, version
// restore, Publish, the AI-failure and used-up-credits paths. Runs against apps/admin-ui/e2e-builder (see config).
import { expect, test, type Page } from '@playwright/test'

const shots = (name: string, project: string) => `builder/screenshots/${project}-${name}.png`
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024
const preview = (page: Page) => page.frameLocator('iframe[title="Storefront preview"]')

async function showPreview(page: Page) {
  if (isPhone(page)) await page.getByRole('tab', { name: 'Preview' }).click()
}
async function showChat(page: Page) {
  if (isPhone(page)) await page.getByRole('tab', { name: 'Chat' }).click()
}
async function sendMessage(page: Page, text: string) {
  await showChat(page)
  await page.getByLabel('Describe your business, or ask for a change…').fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}
async function waitDone(page: Page) {
  await expect(page.getByRole('button', { name: 'Send' }).locator('svg.animate-spin')).toHaveCount(0, { timeout: 20_000 })
}

test.beforeEach(async ({ page, request }) => {
  await request.get('/__reset')
  await page.goto('/')
  await expect(page.locator('[data-name="ai-builder"]')).toBeVisible()
})

test('empty chat: welcome, Bangla and English starter prompts, credits for the first build', async ({ page }, info) => {
  await expect(page.getByRole('heading', { name: 'What should we build?' })).toBeVisible()
  await expect(page.getByRole('button', { name: /শাড়ির অনলাইন শপ/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Restaurant in Dhaka/ })).toBeVisible()
  await expect(page.getByTestId('credits')).toHaveText('5 AI builds left today')
  await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled()
  await page.screenshot({ path: shots('01-empty', info.project.name) })
})

test('build, edit, undo, restore and publish: the conversation drives the live preview', async ({ page }, info) => {
  // A starter prompt fills the composer
  await page.getByRole('button', { name: /শাড়ির অনলাইন শপ/ }).click()
  await expect(page.getByLabel('Describe your business, or ask for a change…')).toHaveValue(/জামদানি/)
  await page.getByRole('button', { name: 'Send' }).click()

  // Progress steps while the answer streams
  const steps = page.getByTestId('steps')
  await expect(steps).toBeVisible()
  await expect(steps.locator('li[data-state="active"]')).toHaveCount(1)
  if (!isPhone(page)) await page.screenshot({ path: shots('02-building', info.project.name) })
  await waitDone(page)
  await expect(page.getByTestId('msg-assistant').last()).toContainText('I built "Rongin Sari Ghor"')
  await expect(page.getByTestId('credits')).toHaveText('20 AI edits left today')
  await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled() // a build is published at once

  // On a phone the screen switches to the preview when the site changed
  if (isPhone(page)) await expect(page.getByRole('tab', { name: 'Preview' })).toHaveAttribute('aria-selected', 'true')
  await showPreview(page)
  await expect(preview(page).locator('header b')).toHaveText('Rongin Sari Ghor')
  await page.screenshot({ path: shots('03-built', info.project.name) })

  // Follow-up: colour
  await sendMessage(page, 'make the header green')
  await waitDone(page)
  await expect(page.getByTestId('msg-assistant').last()).toContainText('Done, I applied your change.')
  await expect(page.getByTestId('credits')).toHaveText('19 AI edits left today')
  await showPreview(page)
  await expect(preview(page).locator('body')).toHaveAttribute('data-color', '#15803d')
  await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()

  // Follow-up: a section
  await sendMessage(page, 'add a pricing section')
  await waitDone(page)
  await showPreview(page)
  await expect(preview(page).locator('#pricing')).toBeVisible()
  await page.screenshot({ path: shots('04-edited', info.project.name) })

  // Undo the pricing section
  await page.getByRole('button', { name: 'Undo' }).click()
  await showPreview(page)
  await expect(preview(page).locator('#pricing')).toHaveCount(0)

  // Versions: bring the pricing version back
  await page.getByRole('button', { name: 'Versions' }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('button', { name: 'Restore' }).first()).toBeVisible()
  if (!isPhone(page)) await page.screenshot({ path: shots('05-versions', info.project.name) })
  // Newest first: the undo step, then the pricing edit
  await expect(sheet.getByText('Done, I applied your change.').first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Restore' }).nth(1).click()
  await expect(sheet).toBeHidden()
  await showPreview(page)
  await expect(preview(page).locator('#pricing')).toBeVisible()

  // Publish
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Published', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled()
})

test('an AI failure shows a plain error in the chat and changes nothing', async ({ page }) => {
  await sendMessage(page, 'A sari shop')
  await waitDone(page)
  await sendMessage(page, 'fail please')
  await waitDone(page)
  await expect(page.getByTestId('msg-assistant').last()).toContainText('Nothing on your site changed')
  await expect(page.getByTestId('credits')).toHaveText('20 AI edits left today')
})

test('used-up credits: the limit message, the counter at zero and Send disabled', async ({ page, request }, info) => {
  await sendMessage(page, 'A sari shop')
  await waitDone(page)
  await request.get('/__limit?edits=0')
  await sendMessage(page, 'make it blue')
  await waitDone(page)
  await expect(page.getByTestId('msg-assistant').last()).toContainText("You've used today's AI edits")
  await expect(page.getByTestId('credits')).toHaveText('0 AI edits left today')
  await page.getByLabel('Describe your business, or ask for a change…').fill('one more')
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  await page.screenshot({ path: shots('06-limit', info.project.name) })
})

test('attach a logo: it shows in the composer and on the sent message', async ({ page }) => {
  await showChat(page)
  await page.getByLabel('Logo', { exact: true }).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') })
  await expect(page.locator('[data-name="builder-composer"] img')).toHaveCount(1)
  await sendMessage(page, 'A sari shop with my logo')
  await waitDone(page)
  await expect(page.getByTestId('msg-user').first().locator('img')).toHaveCount(1)
})

test('after login from the public page: the prompt shows, the first build runs, then the preview appears', async ({ page, request }, info) => {
  await request.get('/__order?prompt=' + encodeURIComponent('আমি হাতে বোনা জামদানি শাড়ি বিক্রি করি'))
  await page.goto('/')
  await showChat(page)
  await expect(page.getByTestId('msg-user').first()).toContainText('জামদানি')
  await expect(page.getByTestId('steps')).toBeVisible()
  await page.screenshot({ path: shots('07-after-login-building', info.project.name) })
  await expect(page.getByTestId('msg-assistant').last()).toContainText('Your site is ready', { timeout: 20_000 })
  await showPreview(page)
  await expect(preview(page).locator('header b')).toHaveText('Rongin Sari Ghor')
  await page.screenshot({ path: shots('08-after-login-built', info.project.name) })
})
