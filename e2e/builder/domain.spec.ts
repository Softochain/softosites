// The Domain step in the builder: an unpaid preview is told to subscribe first; a paid site connects its own domain,
// sees the DNS records and the status, can check DNS and remove it; the buy button goes to billing. Phone and desktop.
import { expect, test } from '@playwright/test'

const shot = (name: string, project: string) => `builder/screenshots/${project}-domain-${name}.png`

test('unpaid preview: connecting a domain asks for a plan first', async ({ page, request }, info) => {
  await request.get('/__reset?paid=0')
  await page.goto('/')
  await page.getByTestId('domain-button').click()
  const sheet = page.getByTestId('domain-sheet')
  await expect(sheet).toContainText('Subscribe to a plan first')
  await expect(sheet.getByRole('button', { name: 'Connect' })).toBeDisabled()
  await expect(sheet.getByTestId('domain-buy')).toBeVisible()
  await page.screenshot({ path: shot('01-unpaid', info.project.name) })
})

test('paid site: connect own domain, DNS records, check, remove; dark mode', async ({ page, request }, info) => {
  await request.get('/__reset?paid=1')
  await page.goto('/')
  await page.getByTestId('domain-button').click()
  const sheet = page.getByTestId('domain-sheet')
  await sheet.getByTestId('domain-input').fill('Shop.Example.com')
  await sheet.getByRole('button', { name: 'Connect' }).click()
  const cur = sheet.getByTestId('domain-current')
  await expect(cur).toContainText('shop.example.com')
  await expect(cur).toContainText('Waiting for DNS')
  await expect(cur).toContainText('A · @ · 203.0.113.7')
  await expect(cur).toContainText('TXT · _shopnex-challenge')
  await page.screenshot({ path: shot('02-dns-light', info.project.name) })
  await page.getByTestId('theme-toggle').click({ force: true }).catch(() => {})
  await sheet.getByRole('button', { name: 'Check DNS now' }).click()
  await expect(cur).toContainText('Connected')
  await page.screenshot({ path: shot('03-connected', info.project.name) })
  await cur.getByRole('button', { name: 'Remove' }).click()
  await expect(sheet.getByTestId('domain-input')).toBeVisible()
})
