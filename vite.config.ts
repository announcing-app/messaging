import process from 'node:process'
import { cloudflare } from '@cloudflare/vite-plugin'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

const stateDir = process.env.LOCAL_STATE_DIR
const persistState = stateDir
  ? { path: stateDir }
  : true

function translations() {
  return paraglideVitePlugin({
    project: './project.inlang',
    outdir: './src/client/paraglide',
    strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
  })
}

export default defineConfig({
  plugins: [
    translations(),
    svelte(),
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
})
