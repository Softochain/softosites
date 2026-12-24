import { defineConfig } from '@playwright/test'

// The customer's way into the AI builder, on the softochain.com client dashboard (storefront repo, branch with the
// "Build with AI" buttons) in mock mode: Websites → a site card or the site page → "Build with AI" opens the one-time
// sign-in link with target "ai" (the real link lands on /admin/builder). SF_WEB points at that repo's web/ folder.
//   SF_WEB=K:/sf-aichat/web node node_modules/@playwright/test/cli.js test -c builder/entry/playwright.config.ts
const PORT = 5199
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, channel: process.env.PW_CHANNEL ?? 'chrome', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-390', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: {
    command: `npx vite dev --port ${PORT} --strictPort`,
    cwd: process.env.SF_WEB ?? 'K:/sf-aichat/web',
    env: { VITE_MOCK: '1' },
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
