import process from 'node:process'
import { bindings, defineConfig, exports, triggers } from 'cf/config'
import { baseDomainFor, isDeployed, LOCAL_DATABASE_ID, LOCAL_PUSH_HOST, LOCAL_TURNSTILE_URL } from './src/shared/local.ts'
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' }

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const REQUESTS_PER_MINUTE = 3000
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  '*.push.apple.com',
  '*.push.services.mozilla.com',
  '*.notify.windows.com',
]

export default defineConfig(({ mode }) => {
  const deployed = isDeployed(mode)
  const baseDomain = baseDomainFor(mode, process.env.BASE_DOMAIN)
  const name = mode === 'production'
    ? 'messaging'
    : mode === 'staging'
      ? 'messaging-staging'
      : 'messaging-local'

  return {
    worker: {
      name,
      compatibilityDate: '2026-12-01',
      entrypoint,
      assets: {
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/api/*'],
      },
      domains: deployed
        ? [baseDomain]
        : [],
      triggers: deployed
        ? [
            triggers.fetch({ pattern: `*.${baseDomain}/*`, zone: process.env.ZONE_NAME ?? baseDomain }),
            triggers.scheduled({ schedule: '5 0 * * *' }),
          ]
        : [],
      workersDev: false,
      previewUrls: false,
      observability: {
        enabled: true,
        logs: { invocationLogs: false },
      },
      env: {
        BASE_DOMAIN: bindings.text(baseDomain),
        DB: bindings.d1(deployed
          ? { name }
          : { name, id: LOCAL_DATABASE_ID }),
        REQUESTS: bindings.rateLimit({
          namespace: mode === 'production'
            ? '72701'
            : '72702',
          simple: {
            limit: deployed
              ? REQUESTS_PER_MINUTE
              : 1_000_000,
            period: 60,
          },
        }),
        PUSH_HOSTS: bindings.text((deployed
          ? PUSH_HOSTS
          : [...PUSH_HOSTS, LOCAL_PUSH_HOST]).join(' ')),
        TURNSTILE_VERIFY_URL: bindings.text(mode === 'e2e'
          ? LOCAL_TURNSTILE_URL
          : TURNSTILE_VERIFY_URL),
      },
      exports: {
        Room: exports.durableObject({ storage: 'sqlite' }),
      },
    },
  }
})
