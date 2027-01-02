import { mount } from 'svelte'
import App from './App.svelte'
import { watchInstallPrompt } from './lib/install.svelte.ts'
import { getLocale } from './paraglide/runtime.js'
import './app.css'

if (location.protocol === 'http:' && !isSecureContext) {
  location.protocol = 'https:'
}
else {
  document.documentElement.lang = getLocale()
  watchInstallPrompt()
  mount(App, {
    target: document.getElementById('app')!,
  })
}
