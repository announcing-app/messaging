import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures.ts'
import { answerPassphrase, createRoom, inviteMember, join, openAdmin, openRoom, openRoomWithPassphrase, setPassphrase } from './support/flows.ts'

const PASSPHRASE = 'correct horse battery'

async function repeatRequests(page: Page, path: string): Promise<void> {
  await page.route(path, async (route) => {
    await route.fetch()
    await route.fulfill({
      response: await route.fetch(),
    })
  })
}

async function loseAnswer(page: Page, path: string): Promise<void> {
  let lost = false
  await page.route(path, async (route) => {
    if (lost)
      return await route.continue()
    lost = true
    await route.fetch()
    await route.abort()
  })
}

test('a request that got no answer is sent again by the page', async ({ device }) => {
  const owner = await device()
  for (const path of [
    '**/api/rooms',
    '**/api/room/setup/finish',
    '**/api/room/auth/finish',
  ])
    await loseAnswer(owner.page, path)
  const room = await openRoom(owner, 'Stubborn')
  await openAdmin(owner.page)
  await setPassphrase(owner.page, PASSPHRASE)
  const link = await inviteMember(owner.page, 'Hana')

  const phone = await device()
  await loseAnswer(phone.page, '**/api/room/invite/finish')
  await join(phone, link, PASSPHRASE)
  const laptop = await device({
    hybrid: [phone.authenticator],
  })
  await loseAnswer(laptop.page, '**/api/room/passkeys/finish')
  await laptop.page.goto(room.url)
  await laptop.page.getByTestId('enter-room').click()
  await laptop.page.getByTestId('open-settings').click()
  await laptop.page.getByTestId('add-passkey').click()
  await expect(laptop.page.getByTestId('passkey-added')).toBeVisible()
  await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 2 of 5')
})

test.describe('a request that the browser sends again by itself, because the answer was lost,', () => {
  test('creates and sets up the room once', async ({ device }) => {
    const { page, authenticator } = await device()
    await repeatRequests(page, '**/api/rooms')
    await repeatRequests(page, '**/api/room/setup/finish')
    const room = await createRoom(page, 'Echo')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.credentials()).toHaveLength(1)

    await page.context().clearCookies()
    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('lets a member in once, and out once', async ({ device }) => {
    const owner = await device()
    const room = await openRoom(owner, 'Echo')
    const { page } = owner
    await repeatRequests(page, '**/api/room/auth/finish')
    await repeatRequests(page, '**/api/room/passes/revoke')
    await openAdmin(page)
    await page.getByTestId('open-member').click()
    await expect(page.getByTestId('device')).toHaveCount(1)
    await page.goto(room.url)
    await expect(page.getByTestId('home')).toBeVisible()
    await page.getByTestId('open-settings').click()
    await page.getByTestId('sign-out-here').click()
    await expect(page.getByTestId('enter')).toBeVisible()
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('makes way for the person who was invited', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Echo', PASSPHRASE)
    const forHana = await inviteMember(admin.page, 'Hana')
    const forBen = await inviteMember(admin.page, 'Ben')
    const shared = await device()
    await join(shared, forHana, PASSPHRASE)
    const { page } = shared
    await page.goto('about:blank')
    await repeatRequests(page, '**/api/room/passes/revoke')
    await page.goto(forBen)
    await page.getByTestId('clash-change').click()
    await expect(page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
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

test.describe('the same link, open twice,', () => {
  test('leads into the room in every tab, as soon as one of them has joined', async ({ device }) => {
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
    for (const page of [guest.page, other]) {
      await expect(page.getByTestId('home')).toBeVisible()
      expect(new URL(page.url()).hash).toBe('')
    }
    expect(guest.authenticator.operations).toEqual(['create'])
  })

  test('does not cost the passkey of the person who was invited', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Twins', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const phone = await device()
    const tablet = await device({ authenticator: phone.authenticator })
    for (const { page } of [phone, tablet]) {
      await page.goto(link)
      await answerPassphrase(page, PASSPHRASE)
      await expect(page.getByTestId('create-passkey')).toBeEnabled()
    }
    await phone.page.getByTestId('create-passkey').click()
    await expect(phone.page.getByTestId('home')).toBeVisible()
    await tablet.page.getByTestId('create-passkey').click()
    await expect(tablet.page.getByTestId('notice')).toContainText('This invitation can no longer be used.')
    expect(phone.authenticator.operations).toEqual(['create'])
    await tablet.page.getByTestId('link-used').click()
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('home')).toBeVisible()
  })

  test('does not cost the passkey of the only admin', async ({ device }) => {
    const phone = await device()
    const room = await createRoom(phone.page, 'Twins')
    const tablet = await device({ authenticator: phone.authenticator })
    await tablet.page.goto(room.setupUrl)
    await tablet.page.getByTestId('own-name').fill('Owner')
    await phone.page.getByTestId('create-passkey').click()
    await expect(phone.page.getByTestId('home')).toBeVisible()
    await tablet.page.getByTestId('create-passkey').click()
    await expect(tablet.page.getByTestId('notice')).toContainText('This setup link can no longer be used.')
    expect(phone.authenticator.operations).toEqual(['create'])
    await tablet.page.getByTestId('link-used').click()
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('home')).toBeVisible()
  })

  test('is looked up again before a passkey is created, but not between a prompt and the next try', async ({ device }) => {
    const { page, authenticator } = await device()
    const asked: string[] = []
    page.on('request', (request) => {
      if (/\/(?:setup|invite)\/(?:options|open)$/.test(request.url()))
        asked.push(new URL(request.url()).pathname)
    })
    await createRoom(page, 'Twice')
    expect(asked).toHaveLength(1)
    authenticator.failNext('NotAllowedError', 'create')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('notice')).toContainText('The passkey was not used')
    expect(asked).toHaveLength(2)
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(asked).toHaveLength(2)

    await openAdmin(page)
    await setPassphrase(page, PASSPHRASE)
    const link = await inviteMember(page, 'Hana')
    const guest = await device()
    guest.page.on('request', (request) => {
      if (request.url().endsWith('/invite/open'))
        asked.push('guest')
    })
    await guest.page.goto(link)
    await answerPassphrase(guest.page, PASSPHRASE)
    guest.authenticator.failNext('NotAllowedError', 'create')
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('notice')).toContainText('The passkey was not used')
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
    expect(asked.filter(path => path === 'guest')).toHaveLength(2)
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
