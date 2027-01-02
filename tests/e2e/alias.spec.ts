import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures.ts'
import { hasRoomKey, inviteMember, join, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { operator } from './support/operator.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

test.skip(site.external, 'The commands of the operator need access to the database')

test.describe('a room with an address of its own', () => {
  test('moves with everybody and everything in it, and back', async ({ device, pushableDevice }) => {
    const admin = await pushableDevice()
    const room = await openRoomWithPassphrase(admin, 'Movers', PASSPHRASE)
    const waiting = await inviteMember(admin.page, 'Taro')
    const guest = await device()
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    await sendMessage(guest.page, 'written before the move')
    await admin.page.getByTestId('admin-back').click()
    await admin.page.getByTestId('offer-turn-on').click()
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)
    const endpoint = admin.push.endpoint

    const alias = `move-${randomUUID().slice(0, 8)}`
    const address = site.room(alias)
    expect(await operator('address', room.id, alias.toUpperCase())).toContain(`${address}/`)
    for (const { page } of [admin, guest]) {
      await expect(page.getByTestId('enter')).toBeVisible()
      expect(page.url()).toBe(`${address}/`)
      await page.getByTestId('enter-room').click()
      await expect(page.getByTestId('message-text')).toHaveText('written before the move')
    }
    await expect(admin.page.getByTestId('notification-offer')).toBeVisible()
    expect(endpoint).toBeDefined()

    await admin.page.route('**/api/site', route => route.fulfill({ status: 503 }))
    await admin.page.goto(room.url)
    expect(await hasRoomKey(admin.page)).toBe(false)
    expect(await admin.page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0)
    await admin.page.unroute('**/api/site')

    const late = await device()
    await join(late, waiting, PASSPHRASE)
    expect(late.page.url()).toBe(`${address}/`)
    await expect(late.page.getByTestId('message-text')).toHaveText('written before the move')

    const tablet = await device({ authenticator: guest.authenticator })
    await tablet.page.goto(site.base)
    await tablet.page.getByTestId('open-room').click()
    await expect(tablet.page.getByTestId('enter')).toBeVisible()
    expect(tablet.page.url()).toBe(`${address}/`)

    await operator('address', alias, '--remove')
    await expect(guest.page.getByTestId('not-found')).toBeVisible()
    await guest.page.goto(room.url)
    await guest.page.getByTestId('enter-room').click()
    await expect(guest.page.getByTestId('message-text')).toHaveText('written before the move')
    expect(guest.page.url()).toBe(`${room.url}/`)
  })
})
