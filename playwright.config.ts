import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { defineConfig, devices } from '@playwright/test'
import { LOCAL_DATABASE_ID } from './src/shared/local.ts'
import { DEPLOYED, LOCAL_PORT, site } from './tests/e2e/support/site.ts'

const ci = Boolean(process.env.CI)
const oneOfSeveral = Boolean(process.env.E2E_BUILT)

function localStateDir(): string {
  process.env.LOCAL_STATE_DIR ??= mkdtempSync(join(tmpdir(), 'messaging-e2e-'))
  return process.env.LOCAL_STATE_DIR
}

function localServer() {
  const stateDir = localStateDir()
  return {
    command: [
      `pnpm exec cf d1 migrations apply ${LOCAL_DATABASE_ID} --local --persist-to "${stateDir}"`,
      ...oneOfSeveral
        ? [`pnpm exec vite preview --port ${LOCAL_PORT} --bypass-lock`]
        : [
            'pnpm exec vite build --mode e2e',
            `pnpm exec vite preview --port ${LOCAL_PORT}`,
          ],
    ].join(' && '),
    url: `http://127.0.0.1:${LOCAL_PORT}/`,
    reuseExistingServer: false,
    env: { LOCAL_STATE_DIR: stateDir, CF_SEND_TELEMETRY: 'false' },
  }
}

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/support/setup.ts',
  fullyParallel: true,
  grep: site.external && !process.env.E2E_ALL
    ? new RegExp(DEPLOYED.tag)
    : undefined,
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
    { name: 'rooms', testIgnore: 'service/**' },
    {
      name: 'service',
      testMatch: 'service/**',
      dependencies: ['rooms'],
      fullyParallel: false,
      workers: 1,
    },
  ],
  webServer: site.external
    ? undefined
    : localServer(),
})
