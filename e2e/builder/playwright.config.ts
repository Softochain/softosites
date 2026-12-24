import { defineConfig, devices } from '@playwright/test'

// The AI builder screen against its harness (apps/admin-ui/e2e-builder/server.ts): the real component and oRPC client,
// a mock builder API and stand-in storefront. Desktop and a 390px phone. Screenshots land in e2e/builder/screenshots.
//   node node_modules/@playwright/test/cli.js test -c builder/playwright.config.ts   (from e2e/)
const PORT = 4317
export default defineConfig({
  testDir: '.',
  testMatch: /(ai-builder|preview-mode|domain)\.spec\.ts/,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, channel: process.env.PW_CHANNEL ?? 'chrome', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-390', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium', viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'npx tsx e2e-builder/server.ts',
    cwd: '../../apps/admin-ui',
    url: `http://localhost:${PORT}/__reset`,
    env: { PORT: String(PORT), STEP_MS: '300', WORD_MS: '25' },
    reuseExistingServer: false,
    timeout: 400_000,
  },
})
