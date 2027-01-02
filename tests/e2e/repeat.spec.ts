import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures.ts'
import { answerPassphrase, backToChat, createRoom, inviteMember, openAdmin, openRoom, openRoomWithPassphrase } from './support/flows.ts'

const PASSPHRASE = 'correct horse battery'

async function repeatRequests(page: Page, path: string): Promise<void> {
  await page.route(path, async (route) => {
    await route.fetch()
    await route.fulfill({
      response: await route.fetch(),
    })
  })
}

test.describe('a request that the browser sends again by itself, because the answer was lost,', () => {
  test('sets up the room once', async ({ device }) => {
    const { page, authenticator } = await device()
    const room = await createRoom(page, 'Echo')
    await repeatRequests(page, '**/api/room/setup/finish')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.credentials()).toHaveLength(1)

    await page.context().clearCookies()
    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('lets the invited person join once', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'Echo', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const { page, authenticator, context } = await device()
    await repeatRequests(page, '**/api/room/invite/finish')
    await page.goto(link)
    await answerPassphrase(page, PASSPHRASE)
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('system-message')).toHaveText(['Hana joined.'])
    expect(authenticator.credentials()).toHaveLength(1)
    await page.getByTestId('open-settings').click()
    await expect(page.getByTestId('device')).toHaveCount(1)

    await context.clearCookies()
    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('adds a passkey once', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Echo')
    const laptop = await device({
      hybrid: [phone.authenticator],
    })
    await laptop.page.goto(room.url)
    await laptop.page.getByTestId('enter-room').click()
    await laptop.page.getByTestId('open-settings').click()
    await repeatRequests(laptop.page, '**/api/room/passkeys/finish')
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('passkey-added')).toBeVisible()
    await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 2 of 5')
    expect(laptop.authenticator.credentials()).toHaveLength(1)
  })
})

test.describe('the same link in two tabs', () => {
  test('does not cost the passkey of the person who was invited', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Twins', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const guest = await device()
    const other = await guest.context.newPage()
    for (const page of [guest.page, other]) {
      await page.goto(link)
      await answerPassphrase(page, PASSPHRASE)
      await expect(page.getByTestId('create-passkey')).toBeEnabled()
    }
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
    await other.getByTestId('create-passkey').click()
    await expect(other.getByTestId('notice')).toContainText('This invitation can no longer be used.')
    expect(guest.authenticator.operations).toEqual(['create'])
    await other.getByTestId('link-used').click()
    await expect(other.getByTestId('home')).toBeVisible()
    expect(new URL(other.url()).hash).toBe('')
  })

  test('does not cost the passkey of the only admin', async ({ device }) => {
    const owner = await device()
    const room = await createRoom(owner.page, 'Twins')
    const other = await owner.context.newPage()
    await other.goto(room.setupUrl)
    await other.getByTestId('own-name').fill('Owner')
    await owner.page.getByTestId('create-passkey').click()
    await expect(owner.page.getByTestId('home')).toBeVisible()
    await other.getByTestId('create-passkey').click()
    await expect(other.getByTestId('notice')).toContainText('This setup link can no longer be used.')
    expect(owner.authenticator.operations).toEqual(['create'])
    await owner.context.clearCookies()
    await other.getByTestId('link-used').click()
    await other.getByTestId('enter-room').click()
    await expect(other.getByTestId('home')).toBeVisible()
    await openAdmin(other)
    await backToChat(other)
  })
})

test('leaving the settings while the passkey is asked for a second time registers nothing', async ({ device }) => {
  const phone = await device()
  const room = await openRoom(phone, 'Halfway')
  const galaxy = await device({
    authenticator: { prf: 'get-only' },
    hybrid: [phone.authenticator],
  })
  const { page } = galaxy
  const finished: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/finish'))
      finished.push(new URL(request.url()).pathname)
  })
  await page.goto(room.url)
  await page.getByTestId('enter-room').click()
  for (const answered of [true, false]) {
    await page.getByTestId('open-settings').click()
    galaxy.authenticator.failNext('NotAllowedError', 'get')
    await page.getByTestId('add-passkey').click()
    await expect(page.getByTestId('confirm-passkey')).toBeVisible()
    if (answered) {
      await page.evaluate(() => {
        const ask = navigator.credentials.get
        navigator.credentials.get = async (options) => {
          await new Promise(resolve => addEventListener('answer', resolve, { once: true }))
          navigator.credentials.get = ask
          return await ask(options)
        }
      })
      await page.getByTestId('confirm-passkey').click()
      await expect(page.getByTestId('settings')).toHaveAttribute('data-phase', 'working')
    }
    await page.getByTestId('settings-back').click()
    await page.evaluate(() => dispatchEvent(new Event('answer')))
    await expect.poll(() => galaxy.authenticator.credentials()).toEqual([])
  }
  expect(finished.filter(path => path.endsWith('/passkeys/finish'))).toEqual([])
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')
})
