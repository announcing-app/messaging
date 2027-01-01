import process from 'node:process'
import { defineConfig, devices } from '@playwright/test'
import { LOCAL_PORT, site } from './tests/e2e/support/site.ts'

const ci = Boolean(process.env.CI)

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci
    ? 1
    : 0,
  reporter: [
    [
      ci
        ? 'github'
        : 'list',
    ],
    [
      'html',
      { open: 'never' },
    ],
  ],
  use: {
    ...devices['Pixel 7'],
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium' },
  ],
  webServer: site.external
    ? undefined
    : {
        command: 'pnpm exec vite build --mode e2e && pnpm exec vite preview',
        url: `http://127.0.0.1:${LOCAL_PORT}/`,
        reuseExistingServer: false,
        env: { LOCAL_STATE: 'memory' },
      },
})
