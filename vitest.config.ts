import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const define = { __BUILD__: '"test"', __BASE_DOMAIN__: '"app.localhost"' }

export default defineConfig({
  test: {
    projects: [
      {
        define,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        define,
        plugins: [
          cloudflareTest(async () => ({
            config: true,
            main: './tests/worker/fixtures/entry.ts',
            miniflare: {
              durableObjects: {
                PROBE: { className: 'Probe', useSQLite: true },
              },
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations('./migrations'),
              },
            },
          })),
        ],
        test: {
          name: 'worker',
          include: ['tests/worker/**/*.test.ts'],
          setupFiles: ['./tests/worker/setup.ts'],
        },
      },
    ],
  },
})
