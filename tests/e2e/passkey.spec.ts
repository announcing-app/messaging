import type { Request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { encodeUserHandle, newUserId } from '../../src/shared/handle.ts'
import { LOCATIONS } from '../../src/shared/location.ts'
import { randomBytes, toBase64Url } from '../support/authenticator/core/index.ts'
import { expect, test } from './support/fixtures.ts'
import { createRoom, forgetKey, horizontalOverflow, openCreation, openRoom, submitRoom } from './support/flows.ts'
import { DEPLOYED, site } from './support/site.ts'

function handleOf(id: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(id.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0)))
}

test.describe('creating a room', () => {
  test('the creator makes a room, creates a passkey and is in', DEPLOYED, async ({ device }) => {
    const { page, authenticator } = await device()
    const posts: Request[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST')
        posts.push(request)
    })

    const room = await createRoom(page, 'Climbing club')
    expect(new URL(room.setupUrl).hash).toMatch(/^#setup=[\w-]{43}$/)
    await expect(page.getByTestId('room-name')).toHaveText('Climbing club')
    expect(await horizontalOverflow(page)).toBe(0)

    const name = `Kei ${randomUUID().slice(0, 18)}`
    await page.getByTestId('own-name').fill(' \u3000 ')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('notice')).toHaveText('Enter your name with up to 40 characters.')
    expect(authenticator.operations).toEqual([])
    await page.getByTestId('own-name').fill(` ${name} `)
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('room-name')).toHaveText('Climbing club')
    await expect(page.getByTestId('open-admin')).toBeVisible()
    expect(page.url()).toBe(`${room.url}/`)
    expect(await horizontalOverflow(page)).toBe(0)

    expect(authenticator.operations).toEqual(['create'])
    const [passkey] = authenticator.credentials()
    expect(passkey).toMatchObject({ rpId: site.rpId, userName: 'Climbing club', userDisplayName: 'Climbing club' })
    expect(handleOf(passkey!.userHandle)).toMatch(new RegExp(`^${room.id}\\.[\\w-]{22}$`))

    const finish = posts.find(request => request.url().endsWith('/api/room/setup/finish'))!
    const body = finish.postDataJSON() as { credential: Record<string, unknown>, wrappedKey: { data: string }, name: string }
    expect(Object.keys(body).sort()).toEqual([
      'credential',
      'name',
      'setupToken',
      'wrappedKey',
    ])
    expect(body.name).toMatch(/^[\w-]{254}$/)
    expect(posts.some(request => request.postData()?.includes(name))).toBe(false)
    expect(Object.keys(body.credential).sort()).toEqual([
      'authenticatorAttachment',
      'id',
      'rawId',
      'response',
      'type',
    ])
    expect(Object.keys(body.credential.response as object).sort()).toEqual(['attestationObject', 'clientDataJSON', 'transports'])
    expect(body.wrappedKey.data).toMatch(/^[\w-]{80}$/)
    expect(posts.every(request => !request.postData()?.includes('"prf'))).toBe(true)

    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create'])

    await expect(page.getByTestId('chat-empty')).toContainText('Nobody else is here yet.')
    await page.getByTestId('invite-people').click()
    await page.getByTestId('unlock-admin').click()
    await expect(page.getByTestId('member')).toContainText([name])
  })

  test('a store that returns no key material at creation asks once more', async ({ device }) => {
    const { page, authenticator } = await device({
      authenticator: { prf: 'get-only' },
    })
    await createRoom(page, 'Galaxy room')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create', 'get'])
    expect(authenticator.credentials()).toHaveLength(1)

    await page.context().clearCookies()
    await forgetKey(page)
    await page.reload()
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('the second confirmation can be retried when it is dismissed', async ({ device }) => {
    const { page, authenticator } = await device({
      authenticator: { prf: 'get-only' },
    })
    await createRoom(page, 'Galaxy room')
    authenticator.failNext('NotAllowedError', 'get')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('setup')).toHaveAttribute('data-phase', 'confirm')
    await expect(page.getByTestId('notice')).toContainText('The passkey was not used')
    expect(authenticator.operations).toEqual(['create'])

    await page.getByTestId('confirm-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create', 'get'])
  })

  for (const prf of ['none', 'absent'] as const) {
    test(`a store without key material (${prf}) is refused, and another store then works`, async ({ device }) => {
      const { page, authenticator } = await device({
        authenticator: { prf, honorsSignals: false },
      })
      const room = await createRoom(page, 'Old store')
      await page.getByTestId('create-passkey').click()
      await expect(page.getByTestId('notice')).toContainText('cannot protect the room\'s encryption key')
      await expect(page.getByTestId('setup')).toHaveAttribute('data-phase', 'ready')
      expect(authenticator.operations).toEqual(['create'])

      await page.goto(room.url)
      await expect(page.getByTestId('enter')).toBeVisible()
      await page.getByTestId('enter-room').click()
      await expect(page.getByTestId('notice')).toContainText('not valid for this room')

      authenticator.prf = 'full'
      await page.goto(room.setupUrl)
      await page.getByTestId('own-name').fill('Owner')
      await page.getByTestId('create-passkey').click()
      await expect(page.getByTestId('home')).toBeVisible()
      expect(authenticator.credentials()).toHaveLength(1)
    })
  }

  test('a lost answer leads to the entrance, where the new passkey works', async ({ device }) => {
    const { page, authenticator } = await device()
    await createRoom(page, 'Bad reception')
    await page.route('**/api/room/setup/finish', async (route) => {
      await route.fetch()
      await route.abort()
    })
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('enter')).toContainText('The connection was lost')
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.credentials()).toHaveLength(1)
  })

  test('a refused passkey is removed from a store that can remove it', async ({ device }) => {
    const { page, authenticator } = await device({
      authenticator: { prf: 'none' },
    })
    const room = await createRoom(page, 'Tidy store')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('notice')).toContainText('cannot protect the room\'s encryption key')
    expect(authenticator.signals).toHaveLength(1)
    expect(authenticator.credentials()).toEqual([])

    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('notice')).toContainText('No passkey was used')
  })

  test('the region is suggested, can be changed, and is sent with the room', async ({ device }) => {
    const { page } = await device()
    await openCreation(page)
    const region = page.getByLabel('Region')
    const suggested = await region.inputValue()
    expect(LOCATIONS as readonly string[]).toContain(suggested)
    await expect(region.locator('option')).toHaveCount(LOCATIONS.length)
    await expect(page.getByTestId('base')).toContainText('not a guarantee')
    expect(await horizontalOverflow(page)).toBe(0)

    const chosen = suggested === 'weur'
      ? 'oc'
      : 'weur'
    await region.selectOption(chosen)
    const [request] = await Promise.all([
      page.waitForRequest(candidate => candidate.url().endsWith('/api/rooms')),
      submitRoom(page, 'Far away'),
    ])
    expect(request.postDataJSON()).toMatchObject({ name: 'Far away', location: chosen })
  })

  test('dismissing the passkey prompt leaves the setup ready for another try', async ({ device }) => {
    const { page, authenticator } = await device()
    await createRoom(page, 'Second try')
    authenticator.failNext()
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('notice')).toContainText('The passkey was not used')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.credentials()).toHaveLength(1)
  })

  test('the setup link works once, and the room name is hidden from visitors', async ({ device }) => {
    const creator = await device()
    const room = await openRoom(creator, 'Secret plans')

    const visitor = await device()
    await visitor.page.goto(room.setupUrl)
    await expect(visitor.page.getByTestId('notice')).toContainText('can no longer be used')
    await expect(visitor.page.getByTestId('create-passkey')).toHaveCount(0)
    await expect(visitor.page.locator('body')).not.toContainText('Secret plans')

    await visitor.page.goto(room.url)
    await expect(visitor.page.getByTestId('enter')).toBeVisible()
    await expect(visitor.page.locator('body')).not.toContainText('Secret plans')
  })

  test('going back from the setup page leaves the base page usable', async ({ device }) => {
    const { page } = await device()
    await createRoom(page, 'Back and forth')
    await page.goBack()
    await expect(page.getByTestId('base')).toBeVisible()
    await expect(page.getByTestId('open-room')).toBeEnabled()
  })

  test('a made-up setup link is refused', async ({ device }) => {
    const creator = await device()
    const room = await createRoom(creator.page, 'Unclaimed')
    const visitor = await device()
    await visitor.page.goto(`${room.url}/#setup=${toBase64Url(randomBytes(32))}`)
    await expect(visitor.page.getByTestId('notice')).toContainText('can no longer be used')
    await visitor.page.goto(`${room.url}/#setup=`)
    await expect(visitor.page.getByTestId('enter')).toBeVisible()
  })
})

test.describe('entering a room again', () => {
  test('with the entry pass and the key in place, nothing is asked', async ({ device }) => {
    const creator = await device()
    const room = await openRoom(creator, 'Quiet room')
    const second = await creator.context.newPage()
    await second.goto(room.url)
    await expect(second.getByTestId('home')).toBeVisible()
    expect(creator.authenticator.operations).toEqual(['create'])
  })

  test('without the entry pass, one confirmation is enough', DEPLOYED, async ({ device }) => {
    const { page, context, authenticator } = await device()
    await openRoom({ page, context, authenticator }, 'Pass lost')
    await context.clearCookies()
    await page.reload()
    await expect(page.getByTestId('enter')).toBeVisible()
    await expect(page.locator('body')).not.toContainText('Pass lost')
    expect(await horizontalOverflow(page)).toBe(0)

    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('room-name')).toHaveText('Pass lost')
    expect(authenticator.operations).toEqual(['create', 'get'])

    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create', 'get'])
  })

  test('without the key, one confirmation is enough', async ({ device }) => {
    const { page, context, authenticator } = await device()
    await openRoom({ page, context, authenticator }, 'Key lost')
    await forgetKey(page)
    await page.reload()
    await expect(page.getByTestId('enter')).toContainText('Enter Key lost')

    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create', 'get'])

    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(authenticator.operations).toEqual(['create', 'get'])
  })

  test('a synced device enters with one confirmation', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Synced')
    const tablet = await device({ authenticator: phone.authenticator })
    await tablet.page.goto(room.url)
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('home')).toBeVisible()
    await expect(tablet.page.getByTestId('room-name')).toHaveText('Synced')
    expect(phone.authenticator.operations).toEqual(['create', 'get'])

    await phone.page.reload()
    await expect(phone.page.getByTestId('home')).toBeVisible()
  })

  test('a device from another ecosystem cannot enter', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Phone only')
    const laptop = await device()
    await laptop.page.goto(room.url)
    await laptop.page.getByTestId('enter-room').click()
    await expect(laptop.page.getByTestId('notice')).toContainText('No passkey was used')
    await expect(laptop.page.getByTestId('enter-room')).toBeEnabled()
    await expect(laptop.page.getByTestId('home')).toHaveCount(0)
  })

  test('dismissing the prompt can be followed by another try', async ({ device }) => {
    const { page, context, authenticator } = await device()
    await openRoom({ page, context, authenticator }, 'Try again')
    await context.clearCookies()
    await page.reload()
    authenticator.failNext()
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('notice')).toContainText('No passkey was used')
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('choosing the passkey of another room offers the way there', async ({ device }) => {
    const { page, context, authenticator } = await device()
    const first = await openRoom({ page, context, authenticator }, 'First room')
    const second = await openRoom({ page, context, authenticator }, 'Second room')
    expect(authenticator.credentials()).toHaveLength(2)

    await context.clearCookies()
    await page.goto(first.url)
    authenticator.select = candidates => candidates.find(candidate => candidate.userName === 'Second room')!
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('notice')).toContainText('belongs to another room')
    await expect(page.getByTestId('other-room')).toHaveAttribute('href', `${second.url}/`)

    authenticator.select = candidates => candidates.find(candidate => candidate.userName === 'First room')!
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('room-name')).toHaveText('First room')

    await page.goto(first.url)
    await context.clearCookies()
    await page.reload()
    authenticator.select = candidates => candidates.find(candidate => candidate.userName === 'Second room')!
    await page.getByTestId('enter-room').click()
    await page.getByTestId('other-room').click()
    await expect(page).toHaveURL(`${second.url}/`)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('room-name')).toHaveText('Second room')
  })

  test('a passkey the room does not know is refused', async ({ device }) => {
    const creator = await device()
    const room = await openRoom(creator, 'Members only')

    const stranger = await device()
    await stranger.authenticator.create(room.url, {
      rp: { id: site.rpId, name: 'Messaging' },
      user: {
        id: encodeUserHandle({
          roomId: room.id,
          userId: newUserId(),
        }),
        name: 'Members only',
        displayName: 'Members only',
      },
      challenge: toBase64Url(randomBytes(32)),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
      ],
    })
    await stranger.page.goto(room.url)
    await stranger.page.getByTestId('enter-room').click()
    await expect(stranger.page.getByTestId('notice')).toContainText('not valid for this room')
    await expect(stranger.page.getByTestId('home')).toHaveCount(0)
    await stranger.page.reload()
    await expect(stranger.page.getByTestId('enter')).toBeVisible()
  })

  test('the entry pass is kept from scripts and from other rooms', DEPLOYED, async ({ device }) => {
    const { page, context, authenticator } = await device()
    const first = await openRoom({ page, context, authenticator }, 'First room')
    expect(await page.evaluate(() => document.cookie)).toBe('')
    const cookies = await context.cookies()
    expect(cookies).toHaveLength(1)
    expect(cookies[0]).toMatchObject({
      name: '__Host-pass',
      domain: new URL(first.url).hostname,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
    })

    const requests: Request[] = []
    page.on('request', request => requests.push(request))
    const second = await createRoom(page, 'Second room')
    await page.goto(site.base)
    await expect(page.getByTestId('base')).toBeVisible()
    const elsewhere = requests.filter(request => !request.url().startsWith(first.url))
    expect(elsewhere.length).toBeGreaterThan(3)
    for (const request of elsewhere)
      expect(await request.headerValue('cookie'), request.url()).toBeNull()
    expect(second.id).not.toBe(first.id)
  })
})

test.describe('adding a passkey', () => {
  test('a device from another ecosystem enters through the phone and adds its own passkey', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Two devices')
    const laptop = await device({
      hybrid: [phone.authenticator],
    })
    const posts: Request[] = []
    laptop.page.on('request', (request) => {
      if (request.method() === 'POST')
        posts.push(request)
    })

    await laptop.page.goto(room.url)
    await laptop.page.getByTestId('enter-room').click()
    await expect(laptop.page.getByTestId('home')).toBeVisible()
    expect(phone.authenticator.operations).toEqual(['create', 'get'])
    expect(laptop.authenticator.operations).toEqual([])

    await laptop.page.getByTestId('open-settings').click()
    await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')
    expect(await horizontalOverflow(laptop.page)).toBe(0)
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('passkey-added')).toBeVisible()
    await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 2 of 5')
    expect(phone.authenticator.operations).toEqual(['create', 'get', 'get'])
    expect(laptop.authenticator.operations).toEqual(['create'])
    const [added] = laptop.authenticator.credentials()
    expect(added).toMatchObject({ rpId: site.rpId, userName: 'Two devices' })
    expect(added!.userHandle).toBe(phone.authenticator.credentials()[0]!.userHandle)

    const finish = posts.find(request => request.url().endsWith('/api/room/passkeys/finish'))!
    const body = finish.postDataJSON() as { credential: Record<string, unknown>, wrappedKey: { data: string } }
    expect(Object.keys(body).sort()).toEqual(['credential', 'wrappedKey'])
    expect(Object.keys(body.credential.response as object).sort()).toEqual(['attestationObject', 'clientDataJSON', 'transports'])
    expect(body.wrappedKey.data).toMatch(/^[\w-]{80}$/)
    expect(posts.every(request => !request.postData()?.includes('"prf'))).toBe(true)

    await laptop.page.getByTestId('settings-back').click()
    await expect(laptop.page.getByTestId('home')).toBeVisible()

    const later = await device({ authenticator: laptop.authenticator })
    await later.page.goto(room.url)
    await later.page.getByTestId('enter-room').click()
    await expect(later.page.getByTestId('home')).toBeVisible()
    await expect(later.page.getByTestId('room-name')).toHaveText('Two devices')
    expect(laptop.authenticator.operations).toEqual(['create', 'get'])
    expect(phone.authenticator.operations).toEqual(['create', 'get', 'get'])

    await later.page.getByTestId('open-settings').click()
    await expect(later.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 2 of 5')
  })

  test('a device that already holds the passkey is told so', async ({ device }) => {
    const phone = await device()
    await openRoom(phone, 'Same store')
    await phone.page.getByTestId('open-settings').click()
    await phone.page.getByTestId('add-passkey').click()
    await expect(phone.page.getByTestId('notice')).toContainText('already has a passkey for this room')
    await expect(phone.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')
    await expect(phone.page.getByTestId('add-passkey')).toBeEnabled()
    expect(phone.authenticator.operations).toEqual(['create', 'get'])
    expect(phone.authenticator.credentials()).toHaveLength(1)
  })

  test('a store that returns no key material at creation asks once more', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Second look')
    const galaxy = await device({
      authenticator: { prf: 'get-only' },
      hybrid: [phone.authenticator],
    })
    await galaxy.page.goto(room.url)
    await galaxy.page.getByTestId('enter-room').click()
    await galaxy.page.getByTestId('open-settings').click()

    galaxy.authenticator.failNext('NotAllowedError', 'get')
    await galaxy.page.getByTestId('add-passkey').click()
    await expect(galaxy.page.getByTestId('settings')).toHaveAttribute('data-phase', 'confirm')
    await expect(galaxy.page.getByTestId('notice')).toContainText('The passkey was not used')
    expect(galaxy.authenticator.operations).toEqual(['create'])
    await expect(galaxy.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')

    await galaxy.page.getByTestId('confirm-passkey').click()
    await expect(galaxy.page.getByTestId('passkey-added')).toBeVisible()
    await expect(galaxy.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 2 of 5')
    expect(galaxy.authenticator.operations).toEqual(['create', 'get'])
  })

  test('a store without key material is refused and nothing is registered', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Old laptop')
    const laptop = await device({
      authenticator: { prf: 'none' },
      hybrid: [phone.authenticator],
    })
    await laptop.page.goto(room.url)
    await laptop.page.getByTestId('enter-room').click()
    await laptop.page.getByTestId('open-settings').click()
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('notice')).toContainText('cannot protect the room\'s encryption key')
    await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')

    laptop.authenticator.prf = 'full'
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('passkey-added')).toBeVisible()
    expect(laptop.authenticator.credentials()).toHaveLength(1)
  })

  test('dismissing either prompt leaves everything as it was', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Second thoughts')
    const laptop = await device({
      hybrid: [phone.authenticator],
    })
    await laptop.page.goto(room.url)
    await laptop.page.getByTestId('enter-room').click()
    await laptop.page.getByTestId('open-settings').click()

    phone.authenticator.failNext('NotAllowedError', 'get')
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('notice')).toContainText('The passkey was not used')
    expect(laptop.authenticator.operations).toEqual([])

    laptop.authenticator.failNext('NotAllowedError', 'create')
    await laptop.page.getByTestId('add-passkey').click()
    await expect(laptop.page.getByTestId('notice')).toContainText('The passkey was not used')
    expect(laptop.authenticator.credentials()).toHaveLength(0)
    await expect(laptop.page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')

    await laptop.page.reload()
    await expect(laptop.page.getByTestId('home')).toBeVisible()
  })
})

test.describe('opening a room from the base domain', () => {
  test('the chosen passkey leads to its room', DEPLOYED, async ({ device }) => {
    const { page, context, authenticator } = await device()
    const first = await openRoom({ page, context, authenticator }, 'First room')
    const second = await openRoom({ page, context, authenticator }, 'Second room')

    await page.goto(site.base)
    authenticator.select = candidates => candidates.find(candidate => candidate.userName === 'First room')!
    await page.getByTestId('open-room').click()
    await expect(page).toHaveURL(`${first.url}/`)
    await expect(page.getByTestId('room-name')).toHaveText('First room')

    await page.goto(site.base)
    authenticator.select = undefined
    await page.getByTestId('open-room').click()
    await expect(page).toHaveURL(`${second.url}/`)
    await expect(page.getByTestId('room-name')).toHaveText('Second room')
  })

  test('a synced device finds the room and enters with its passkey', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Found again')
    const tablet = await device({ authenticator: phone.authenticator })
    await tablet.page.goto(site.base)
    await tablet.page.getByTestId('open-room').click()
    await expect(tablet.page).toHaveURL(`${room.url}/`)
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('room-name')).toHaveText('Found again')
  })

  test('without a passkey there is nowhere to go', async ({ device }) => {
    const { page } = await device()
    await page.goto(site.base)
    await page.getByTestId('open-room').click()
    await expect(page.getByTestId('notice')).toContainText('No passkey was chosen')
    await expect(page).toHaveURL(`${site.base}/`)
    await expect(page.getByTestId('open-room')).toBeEnabled()
  })
})

test('a browser that cannot offer passkeys says so', async ({ page }) => {
  await page.goto(site.base)
  await page.getByTestId('open-room').click()
  await expect(page.getByTestId('notice')).toContainText('This browser cannot use passkeys')
})

test.describe('Japanese', () => {
  test('creating and entering a room is shown in Japanese', async ({ device }) => {
    const { page, context } = await device({ locale: 'ja-JP' })
    await createRoom(page, '山の会')
    await expect(page.getByTestId('setup')).toContainText('パスキーを作る')
    await expect(page.getByTestId('room-name')).toHaveText('山の会')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toContainText('まだ、ほかに誰もいません')

    await forgetKey(page)
    await page.reload()
    await expect(page.getByTestId('enter')).toContainText('山の会 に入る')
    await context.clearCookies()
    await page.reload()
    await expect(page.getByTestId('enter')).toContainText('この Room に入る')
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('room-name')).toHaveText('山の会')

    await page.getByTestId('open-settings').click()
    await expect(page.getByTestId('settings')).toContainText('この端末にパスキーを追加')
    await expect(page.getByTestId('passkey-count')).toHaveText('登録済みのパスキー: 1 / 5')
    await page.getByTestId('add-passkey').click()
    await expect(page.getByTestId('notice')).toContainText('この Room のパスキーが既にあります')
  })

  test('the region is offered in Japanese', async ({ device }) => {
    const { page } = await device({ locale: 'ja-JP' })
    await page.goto(site.base)
    await expect(page.getByLabel('地域').locator('option[value="apac"]')).toHaveText('アジア太平洋')
    await expect(page.getByTestId('base')).toContainText('保証ではなく')
  })
})
