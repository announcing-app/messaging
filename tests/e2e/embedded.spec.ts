import { asApp } from './support/browsers.ts'
import { expect, test } from './support/fixtures.ts'
import { horizontalOverflow, inviteMember, openRoomWithPassphrase } from './support/flows.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

test.describe('a page that was opened inside another app', () => {
  test('sends the reader of an invitation to a real browser, with the invitation', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Chat app', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hanako')
    const secret = new URL(link).hash

    const line = await device()
    await asApp(line.context, 'line')
    await line.page.goto(link)
    await expect(line.page.getByTestId('open-in-browser')).toHaveAttribute('data-way', 'line')
    await expect(line.page.getByTestId('open-in-browser')).toContainText('Passkeys may not work here')
    expect(await horizontalOverflow(line.page)).toBe(0)
    const outside = new URL((await line.page.getByTestId('open-outside').getAttribute('href'))!)
    expect(outside.searchParams.get('openExternalBrowser')).toBe('1')
    expect(outside.hash).toBe(secret)

    const instagram = await device()
    await asApp(instagram.context, 'instagram')
    await instagram.page.goto(link)
    const intent = await instagram.page.getByTestId('open-outside').getAttribute('href')
    expect(intent).toBe(`intent://${new URL(link).host}/?openExternalBrowser=1${secret}#Intent;scheme=${new URL(link).protocol.slice(0, -1)};end`)
  })

  test('explains the way out where there is no link for it, and can be ignored', async ({ device }) => {
    const phone = await device()
    await phone.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await asApp(phone.context, 'other')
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
    await asApp(phone.context, 'other')
    await phone.context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', {
      get: () => true,
    }))
    await phone.page.goto(`${site.base}/`)
    await expect(phone.page.getByTestId('base')).toBeVisible()
  })
})
