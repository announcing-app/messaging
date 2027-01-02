import type { BrowserContext } from '@playwright/test'
import { expect, test } from './support/fixtures.ts'
import { horizontalOverflow, inviteMember, openRoomWithPassphrase } from './support/flows.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'
const LINE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/15.1.0'
const INSTAGRAM = 'Mozilla/5.0 (Linux; Android 15; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.0 Android'
const WEBVIEW = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

async function inside(context: BrowserContext, userAgent: string): Promise<void> {
  await context.addInitScript(value => Object.defineProperty(Navigator.prototype, 'userAgent', {
    get: () => value,
  }), userAgent)
}

test.describe('a page that was opened inside another app', () => {
  test('sends the reader of an invitation to a real browser, with the invitation', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Chat app', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hanako')
    const secret = new URL(link).hash

    const line = await device()
    await inside(line.context, LINE)
    await line.page.goto(link)
    await expect(line.page.getByTestId('open-in-browser')).toHaveAttribute('data-way', 'line')
    await expect(line.page.getByTestId('open-in-browser')).toContainText('passkeys may not work')
    expect(await horizontalOverflow(line.page)).toBe(0)
    const outside = new URL((await line.page.getByTestId('open-outside').getAttribute('href'))!)
    expect(outside.searchParams.get('openExternalBrowser')).toBe('1')
    expect(outside.hash).toBe(secret)

    const instagram = await device()
    await inside(instagram.context, INSTAGRAM)
    await instagram.page.goto(link)
    const intent = await instagram.page.getByTestId('open-outside').getAttribute('href')
    expect(intent).toBe(`intent://${new URL(link).host}/?openExternalBrowser=1${secret}#Intent;scheme=${new URL(link).protocol.slice(0, -1)};end`)
  })

  test('explains the way out where there is no link for it, and can be ignored', async ({ device }) => {
    const phone = await device()
    await phone.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await inside(phone.context, WEBVIEW)
    await phone.page.goto(`${site.base}/`)
    await expect(phone.page.getByTestId('open-in-browser')).toHaveAttribute('data-way', 'manual')
    await expect(phone.page.getByTestId('open-in-browser')).toContainText('Open in Safari')
    await expect(phone.page.getByTestId('open-outside')).toHaveCount(0)
    await phone.page.getByTestId('copy-address').click()
    await expect(phone.page.getByTestId('address-copied')).toBeVisible()
    expect(await phone.page.evaluate(() => navigator.clipboard.readText())).toBe(`${site.base}/`)

    await phone.page.getByTestId('continue-here').click()
    await expect(phone.page.getByTestId('base')).toBeVisible()
  })

  test('is not mistaken for a room on the home screen', async ({ device }) => {
    const phone = await device()
    await inside(phone.context, WEBVIEW)
    await phone.context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', {
      get: () => true,
    }))
    await phone.page.goto(`${site.base}/`)
    await expect(phone.page.getByTestId('base')).toBeVisible()
  })
})
