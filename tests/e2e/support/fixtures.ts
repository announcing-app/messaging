import type { BrowserContext, Page } from '@playwright/test'
import type { SoftAuthenticatorOptions } from '../../support/authenticator/core/index.ts'
import { test as base } from '@playwright/test'
import { SoftAuthenticator } from '../../support/authenticator/core/index.ts'
import { attachAuthenticator } from '../../support/authenticator/playwright.ts'

export interface Device {
  context: BrowserContext
  page: Page
  authenticator: SoftAuthenticator
}

export interface DeviceOptions {
  authenticator?: SoftAuthenticator | SoftAuthenticatorOptions
  hybrid?: SoftAuthenticator[]
  locale?: string
}

interface Fixtures {
  device: (options?: DeviceOptions) => Promise<Device>
}

export const test = base.extend<Fixtures>({
  device: async ({ browser, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale }, use) => {
    const contexts: BrowserContext[] = []
    await use(async (options = {}) => {
      const authenticator = options.authenticator instanceof SoftAuthenticator
        ? options.authenticator
        : new SoftAuthenticator(options.authenticator)
      const context = await browser.newContext({
        viewport,
        userAgent,
        deviceScaleFactor,
        isMobile,
        hasTouch,
        locale: options.locale ?? locale,
      })
      contexts.push(context)
      await attachAuthenticator(context, authenticator, { hybrid: options.hybrid })
      return { context, page: await context.newPage(), authenticator }
    })
    await Promise.all(contexts.map(context => context.close()))
  },
})

export { expect } from '@playwright/test'
