import type { Plugin } from 'vite'
import process from 'node:process'
import { cloudflare } from '@cloudflare/vite-plugin'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'
import { baseDomainFor } from './src/shared/local.ts'

process.env.BUILD_ID ??= Date.now().toString(36)

const stateDir = process.env.LOCAL_STATE_DIR
const persistState = stateDir
  ? { path: stateDir }
  : true

const TURNSTILE = 'https://challenges.cloudflare.com'
const CONTENT_POLICY = {
  'default-src': `'none'`,
  'script-src': `'self'`,
  'style-src': `'self'`,
  'img-src': `'self' blob:`,
  'connect-src': `'self'`,
  'manifest-src': `'self'`,
  'worker-src': `'self'`,
  'base-uri': `'none'`,
  'form-action': `'none'`,
  'frame-ancestors': `'none'`,
}

function contentPolicy(changes: Record<string, string> = {}): string {
  const directives = Object.entries({
    ...CONTENT_POLICY,
    ...changes,
  }).map(([name, sources]) => `${name} ${sources}`)
  return `Content-Security-Policy: ${directives.join('; ')}`
}

function pageHeaders(baseDomain: string): string {
  return `/*
  ${contentPolicy()}
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
https://${baseDomain}/*
  ! Content-Security-Policy
  ${contentPolicy({
    'script-src': `'self' ${TURNSTILE}`,
    'frame-src': TURNSTILE,
  })}
`
}

function headers(baseDomain: string): Plugin {
  return {
    name: 'page-headers',
    applyToEnvironment: environment => environment.name === 'client',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: pageHeaders(baseDomain),
      })
    },
  }
}

function translations() {
  return paraglideVitePlugin({
    project: './project.inlang',
    outdir: './src/client/paraglide',
    strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
  })
}

export default defineConfig(({ command, mode, isPreview }) => ({
  define: isPreview
    ? {}
    : {
        __BUILD__: JSON.stringify(process.env.BUILD_ID),
        __BASE_DOMAIN__: JSON.stringify(baseDomainFor(mode, process.env.BASE_DOMAIN).toLowerCase()),
      },
  plugins: [
    translations(),
    svelte(),
    command === 'build' && headers(baseDomainFor(mode, process.env.BASE_DOMAIN)),
    cloudflare({
      persistState,
      inspectorPort: false,
      viteEnvironment: { name: 'worker' },
    }),
  ],
  worker: {
    format: 'iife',
    plugins: () => [
      translations(),
    ],
    rolldownOptions: {
      output: { entryFileNames: 'sw.js' },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: { 'Service-Worker-Allowed': '/' },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
}))
