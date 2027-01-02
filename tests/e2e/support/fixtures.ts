import type { BrowserContext, Page } from '@playwright/test'
import type { SoftAuthenticatorOptions } from '../../support/authenticator/core/index.ts'
import type { PushDevice, PushOptions, PushServer } from '../../support/push/playwright.ts'
import { test as base } from '@playwright/test'
import { SoftAuthenticator } from '../../support/authenticator/core/index.ts'
import { attachAuthenticator } from '../../support/authenticator/playwright.ts'
import { attachPush, startPushServer } from '../../support/push/playwright.ts'

export interface Device {
  context: BrowserContext
  page: Page
  authenticator: SoftAuthenticator
}

export interface PushableDevice extends Device {
  push: PushDevice
}

export interface DeviceOptions {
  authenticator?: SoftAuthenticator | SoftAuthenticatorOptions
  hybrid?: SoftAuthenticator[]
  locale?: string
}

interface Fixtures {
  openDevice: (options: DeviceOptions, prepare?: (context: BrowserContext) => Promise<void>) => Promise<Device>
  device: (options?: DeviceOptions) => Promise<Device>
  pushableDevice: (options?: DeviceOptions & PushOptions) => Promise<PushableDevice>
}

interface WorkerFixtures {
  pushServer: PushServer
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  pushServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const server = await startPushServer()
      await use(server)
      await server.close()
    },
    { scope: 'worker' },
  ],
  openDevice: async ({ browser, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale }, use) => {
    const contexts: BrowserContext[] = []
    await use(async (options, prepare) => {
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
      await prepare?.(context)
      return { context, page: await context.newPage(), authenticator }
    })
    await Promise.all(contexts.map(context => context.close()))
  },
  device: async ({ openDevice }, use) => {
    await use((options = {}) => openDevice(options))
  },
  pushableDevice: async ({ openDevice, pushServer }, use) => {
    await use(async (options = {}) => {
      let push: PushDevice | undefined
      const device = await openDevice(options, async (context) => {
        push = await attachPush(context, pushServer, options)
      })
      return { ...device, push: push! }
    })
  },
})

export { expect } from '@playwright/test'
