import { randomUUID } from 'node:crypto'
import { expect, test } from '../support/fixtures.ts'
import { answerPassphrase, createRoom, hasRoomKey, inviteMember, join, openAdmin, openRoom, openRoomWithPassphrase, reinvite, sendMessage, setPassphrase } from '../support/flows.ts'
import { operator } from '../support/operator.ts'
import { site } from '../support/site.ts'

const PASSPHRASE = 'correct horse battery'

function newAddress(): { label: string, url: string } {
  const label = `move-${randomUUID().slice(0, 8)}`
  return {
    label,
    url: site.room(label),
  }
}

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

    const { label: alias, url: address } = newAddress()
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

  test('is followed by the pages that were waiting for somebody', async ({ device }) => {
    const owner = await device()
    const room = await createRoom(owner.page, 'Early birds')
    const first = newAddress()
    await operator('address', room.id, first.label)
    await owner.page.getByTestId('create-passkey').click()
    await expect(owner.page).toHaveURL(new RegExp(`^${first.url}/#setup=`))
    await owner.page.getByTestId('own-name').fill('Owner')
    await owner.page.getByTestId('create-passkey').click()
    await expect(owner.page.getByTestId('home')).toBeVisible()

    await openAdmin(owner.page)
    await setPassphrase(owner.page, PASSPHRASE)
    const guest = await device()
    await guest.page.goto(await inviteMember(owner.page, 'Hanako'))
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
    const tablet = await device({ authenticator: owner.authenticator })
    await tablet.page.goto(first.url)
    await expect(tablet.page.getByTestId('enter')).toBeVisible()

    await operator('address', room.id, '--remove')
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page.getByTestId('not-found')).toBeVisible()
    await tablet.page.getByTestId('enter-room').click()
    await expect(tablet.page.getByTestId('not-found')).toBeVisible()
    expect(owner.authenticator.signals).toEqual([])

    await owner.page.goto(room.url)
    await owner.page.getByTestId('enter-room').click()
    await openAdmin(owner.page)
    const link = await reinvite(owner.page, 'Hanako')
    await guest.page.goto(link)
    await expect(guest.page.getByTestId('join')).toHaveAttribute('data-phase', 'passphrase')
    const second = newAddress()
    await operator('address', room.id, second.label)
    await answerPassphrase(guest.page, PASSPHRASE)
    await expect(guest.page).toHaveURL(new RegExp(`^${second.url}/.*#invite=`))
    await answerPassphrase(guest.page, PASSPHRASE)
    await guest.page.getByTestId('create-passkey').click()
    await expect(guest.page.getByTestId('home')).toBeVisible()
  })

  test('never costs a passkey, whatever becomes of the address while a device is away', async ({ device }) => {
    const owner = await device()
    const room = await openRoom(owner, 'Mine')
    const address = newAddress()
    await operator('address', room.id, address.label)
    await expect(owner.page.getByTestId('enter')).toBeVisible()

    let away = false
    const sockets: (() => Promise<void>)[] = []
    await owner.page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      if (away) {
        void route.close({ code: 4000 })
        return
      }
      const server = route.connectToServer()
      sockets.push(async () => {
        await server.close()
        await route.close({ code: 4000 })
      })
    })
    await owner.page.getByTestId('enter-room').click()
    await expect(owner.page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    away = true
    await Promise.all(sockets.map(close => close()))
    await expect(owner.page.getByTestId('reconnecting')).toBeVisible()

    await operator('address', room.id, '--remove')
    const other = await device()
    const taken = await openRoom(other, 'Theirs')
    await operator('address', taken.id, address.label)
    away = false
    await owner.page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(owner.page.getByTestId('enter')).toBeVisible()
    await owner.page.getByTestId('enter-room').click()
    await expect(owner.page.getByTestId('notice')).toContainText('That passkey belongs to another room')
    expect(owner.authenticator.signals).toEqual([])
    await owner.page.getByTestId('other-room').click()
    await owner.page.getByTestId('enter-room').click()
    await expect(owner.page.getByTestId('room-name')).toHaveText('Mine')
  })
})
