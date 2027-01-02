import type { Page } from '@playwright/test'
import { asApp, asSafari } from './support/browsers.ts'
import { expect, test } from './support/fixtures.ts'
import { createRoom, horizontalOverflow, openRoom } from './support/flows.ts'
import { DEPLOYED } from './support/site.ts'

function manifestLink(page: Page) {
  return page.locator('link[rel="manifest"]')
}

test.describe('adding a room to the home screen', () => {
  test('gives the members an app with the name of the room', DEPLOYED, async ({ device }) => {
    const owner = await device()
    const room = await createRoom(owner.page, 'Family')
    await expect(manifestLink(owner.page)).toHaveCount(0)
    await owner.page.getByTestId('create-passkey').click()
    await expect(owner.page.getByTestId('home')).toBeVisible()
    await expect(manifestLink(owner.page)).toHaveCount(1)
    await expect(owner.page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Family')

    const session = await owner.context.newCDPSession(owner.page)
    const { url, errors, data } = await session.send('Page.getAppManifest')
    expect(url).toBe(`${room.url}/api/room/manifest`)
    expect(errors).toEqual([])
    const manifest = JSON.parse(data!) as { icons: { src: string, type: string }[] }
    expect(manifest).toMatchObject({
      name: 'Family',
      short_name: 'Family',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    })
    for (const src of [
      ...manifest.icons.map(icon => icon.src),
      '/apple-touch-icon.png',
      '/badge-96.png',
    ]) {
      const size = await owner.page.evaluate(async (src) => {
        const image = new Image()
        image.src = src
        await image.decode()
        return [image.naturalWidth, image.naturalHeight]
      }, src)
      expect(size[0], src).toBe(size[1])
      expect(size[0], src).toBeGreaterThanOrEqual(96)
    }
  })

  test('tells nothing about the room to someone who is not in it', async ({ device }) => {
    const owner = await device()
    const room = await openRoom(owner, 'Secret plans')
    const visitor = await device()
    await visitor.page.goto(room.url)
    await expect(visitor.page.getByTestId('enter')).toBeVisible()
    await expect(manifestLink(visitor.page)).toHaveCount(0)
    const reply = await visitor.page.evaluate(async () => {
      const response = await fetch('/api/room/manifest')
      return { status: response.status, body: await response.text() }
    })
    expect(reply).toEqual({
      status: 401,
      body: JSON.stringify({ error: 'not_entered' }),
    })
  })

  test('is explained step by step in a browser of an iPhone, where notifications need it', async ({ device }) => {
    const phone = await device()
    await asSafari(phone.context, 'iOS')
    await openRoom(phone, 'iPhone')
    await expect(phone.page.getByTestId('notification-offer')).toContainText('Add this room to your Home Screen')
    await phone.page.getByTestId('offer-steps').click()
    await expect(phone.page.getByTestId('notifications')).toHaveAttribute('data-state', 'needs_home_screen')
    await expect(phone.page.getByTestId('home-screen').getByRole('listitem')).toHaveText([
      'Tap the Share button of the browser.',
      'Choose \u201CAdd to Home Screen\u201D.',
      'Open the room from its new icon, and enter with your passkey.',
      'Turn on notifications in Settings.',
    ])
    await expect(phone.page.getByTestId('home-screen').getByRole('listitem').last()).toBeInViewport()
    expect(await horizontalOverflow(phone.page)).toBe(0)

    await phone.page.getByTestId('settings-back').click()
    await phone.page.getByTestId('offer-decline').click()
    await expect(phone.page.getByTestId('notification-offer')).toHaveCount(0)
    await phone.page.reload()
    await expect(phone.page.getByTestId('chat-empty')).toBeVisible()
    await expect(phone.page.getByTestId('notification-offer')).toHaveCount(0)
  })

  test('is not explained with the steps of an iPhone on a Mac', async ({ device }) => {
    const mac = await device()
    await asSafari(mac.context, 'macOS')
    await openRoom(mac, 'Mac')
    await mac.page.getByTestId('open-settings').click()
    await expect(mac.page.getByTestId('notifications')).toBeVisible()
    await expect(mac.page.getByTestId('home-screen')).toHaveCount(0)
  })

  test('is not explained inside another app, which has no such button', async ({ device }) => {
    const phone = await device()
    await asSafari(phone.context, 'iOS')
    await openRoom(phone, 'Chat app')
    await expect(phone.page.getByTestId('notification-offer')).toBeVisible()

    await asApp(phone.context, 'line')
    await phone.page.reload()
    await expect(phone.page.getByTestId('chat-empty')).toBeVisible()
    await phone.page.getByTestId('open-settings').click()
    await expect(phone.page.getByTestId('notifications')).toHaveAttribute('data-state', 'unsupported')
    await expect(phone.page.getByTestId('home-screen')).toHaveCount(0)
    await phone.page.getByTestId('settings-back').click()
    await expect(phone.page.getByTestId('notification-offer')).toHaveCount(0)
  })

  test('takes one button where the browser can do it', async ({ device }) => {
    const phone = await device()
    const { page } = phone
    await openRoom(phone, 'Android')
    await page.getByTestId('open-settings').click()
    await expect(page.getByTestId('notifications')).toBeVisible()
    await expect(page.getByTestId('home-screen')).toHaveCount(0)
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true })
      const scope = window as unknown as { asked: number }
      scope.asked = 0
      window.dispatchEvent(Object.assign(event, {
        prompt: async () => scope.asked++,
      }))
    })
    await page.getByTestId('add-to-home-screen').click()
    await expect(page.getByTestId('home-screen')).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1)
  })
})
