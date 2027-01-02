import type { BrowserContext } from '@playwright/test'

export const APPS = {
  line: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/15.1.0',
  instagram: 'Mozilla/5.0 (Linux; Android 15; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.0 Android',
  other: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
}

export async function asSafari(context: BrowserContext, system: 'iOS' | 'macOS'): Promise<void> {
  await context.addInitScript((mobile) => {
    Object.defineProperty(navigator, 'standalone', { value: false })
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: mobile
        ? 5
        : 0,
    })
    if (mobile) {
      for (const name of ['PushManager', 'Notification'])
        Reflect.deleteProperty(window, name)
    }
  }, system === 'iOS')
}

export async function asApp(context: BrowserContext, app: keyof typeof APPS): Promise<void> {
  await context.addInitScript(value => Object.defineProperty(Navigator.prototype, 'userAgent', {
    get: () => value,
  }), APPS[app])
}
