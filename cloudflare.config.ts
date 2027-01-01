import process from 'node:process'
import { bindings, defineConfig, exports, triggers } from 'cf/config'
import { LOCAL_BASE_DOMAIN, LOCAL_DATABASE_ID } from './src/shared/local.ts'
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' }

function deployedBaseDomain(mode: string): string {
  const value = process.env.BASE_DOMAIN
  if (!value)
    throw new Error(`BASE_DOMAIN must be set to build in "${mode}" mode`)
  return value
}

export default defineConfig(({ mode }) => {
  const deployed = mode === 'staging' || mode === 'production'
  const baseDomain = deployed
    ? deployedBaseDomain(mode)
    : LOCAL_BASE_DOMAIN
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
          ]
        : [],
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      env: {
        BASE_DOMAIN: bindings.text(baseDomain),
        DB: bindings.d1(deployed
          ? { name }
          : { name, id: LOCAL_DATABASE_ID }),
      },
      exports: {
        Room: exports.durableObject({ storage: 'sqlite' }),
      },
    },
  }
})
