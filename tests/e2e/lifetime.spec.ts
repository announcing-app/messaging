import type { ServerFrame } from '../../src/shared/chat.ts'
import type { PushMessage } from '../../src/shared/push.ts'
import { expect, test } from './support/fixtures.ts'
import { createRoom, hasRoomKey, horizontalOverflow, inviteMember, join, openAdmin, openRoom, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { operator } from './support/operator.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'
const DAY = 24 * 60 * 60 * 1000

function longDate(at: number): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(at)
}

test.describe('deleting a room', () => {
  test('an admin deletes it, and it is gone for everybody', async ({ device }) => {
    const admin = await device()
    const room = await openRoomWithPassphrase(admin, 'The end', PASSPHRASE)
    const guest = await device()
    await join(guest, await inviteMember(admin.page, 'Hanako'), PASSPHRASE)
    const away = await device({ authenticator: guest.authenticator })
    await sendMessage(guest.page, 'hello')
    await expect(admin.page.getByTestId('deletion')).toHaveCount(0)

    await admin.page.getByTestId('delete-room-ask').click()
    await expect(admin.page.getByTestId('delete-room')).toContainText('cannot be undone')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('delete-room-no').click()
    await admin.page.getByTestId('delete-room-ask').click()
    admin.authenticator.failNext('NotAllowedError', 'get')
    await admin.page.getByTestId('delete-room-yes').click()
    await expect(admin.page.getByTestId('notice')).toContainText('The passkey was not used')
    await expect(guest.page.getByTestId('home')).toBeVisible()

    await admin.page.getByTestId('delete-room-yes').click()
    for (const { page, authenticator, context } of [admin, guest]) {
      await expect(page.getByTestId('deleted')).toHaveText('This room was deleted.')
      expect(await hasRoomKey(page)).toBe(false)
      await expect.poll(() => authenticator.credentials()).toEqual([])
      await page.reload()
      await expect(page.getByTestId('not-found')).toContainText('The room was deleted, or the address is wrong')
      expect((await context.cookies(room.url)).length).toBe(page === admin.page
        ? 0
        : 1)
    }
    await away.page.goto(room.url)
    await expect(away.page.getByTestId('not-found')).toBeVisible()
  })

  test('the base domain clears away the passkey of a room that is gone', async ({ device }) => {
    const admin = await device({
      authenticator: { honorsSignals: false },
    })
    await openRoom(admin, 'Forgotten')
    await openAdmin(admin.page)
    await admin.page.getByTestId('delete-room-ask').click()
    await admin.page.getByTestId('delete-room-yes').click()
    await expect(admin.page.getByTestId('deleted')).toBeVisible()
    expect(admin.authenticator.credentials()).toHaveLength(1)

    admin.authenticator.honorsSignals = true
    await admin.page.goto(site.base)
    await admin.page.getByTestId('open-room').click()
    await expect(admin.page.getByTestId('notice')).toHaveText('That room no longer exists.')
    await expect.poll(() => admin.authenticator.credentials()).toEqual([])
  })
})

test.describe('a room that nobody uses', () => {
  test('tells its creator from the start until when somebody has to join', async ({ device }) => {
    const admin = await device()
    await openRoom(admin, 'Alone')
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('deletion')).toHaveText(
      `Nobody else has joined yet. Unless somebody does, this room will be deleted on ${longDate(Date.now() + 30 * DAY)}.`,
    )
    await expect(admin.page.getByTestId('storage-expands')).toHaveText(
      'It grows to 500 MB once the room is 7 days old and 2 members have written.',
    )
  })

  test('shows the warning in the conversation', async ({ device }) => {
    const admin = await device()
    await openRoom(admin, 'Silence')
    const sentAt = Date.UTC(2027, 6, 1, 12)
    await admin.page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      const server = route.connectToServer()
      server.onMessage((text) => {
        const frame = JSON.parse(String(text)) as ServerFrame
        if (frame.t === 'hello') {
          frame.messages.push(...(['unjoined', 'idle', 'from a later version'] as const).map((kind, index) => ({
            seq: index + 1,
            id: `notice-${index}`,
            sender: null,
            kind: kind as 'idle',
            body: null,
            target: null,
            reactions: [],
            sentAt,
            rev: index + 1,
            deleted: null,
          })))
        }
        route.send(JSON.stringify(frame))
      })
    })
    await admin.page.reload()
    await expect(admin.page.getByTestId('system-message')).toHaveText([
      'Nobody else has joined yet. Unless somebody does, this room will be deleted on July 8, 2027.',
      'Nobody has written for six months. Unless somebody does, this room will be deleted on August 1, 2027.',
    ])
  })

  test('warns in a notification, even on a device that has lost the key', async ({ pushableDevice }) => {
    test.skip(site.external, 'A deployed environment cannot reach the push service of the tests')
    const admin = await pushableDevice()
    const room = await openRoom(admin, 'Lonely')
    await admin.page.getByTestId('offer-turn-on').click()
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)
    await admin.push.blockKeyStore()
    const message: PushMessage = {
      web_push: 8030,
      mutable: true,
      app_badge: 1,
      notification: {
        title: 'Lonely',
        body: 'New message',
        navigate: `${room.url}/`,
        data: {
          roomId: room.id,
          id: 'n'.repeat(22),
          kind: 'idle',
          sentAt: Date.UTC(2027, 6, 1, 12),
          preview: null,
          sender: null,
          unread: 1,
        },
      },
    }
    await admin.push.receive(JSON.stringify(message))
    await expect.poll(() => admin.push.texts()).toEqual([
      'Lonely | Nobody has written for six months. Unless somebody does, this room will be deleted on August 1, 2027.',
    ])
  })

  test('is explained in Japanese', async ({ device }) => {
    const first = await device()
    const room = await openRoom(first, 'ひとり')
    const { page } = await device({ authenticator: first.authenticator, locale: 'ja-JP' })
    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await openAdmin(page)
    const date = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' }).format(Date.now() + 30 * DAY)
    await expect(page.getByTestId('deletion')).toHaveText(`まだ誰も参加していません。このままだと、この Room は ${date}に削除されます。`)
    await expect(page.getByTestId('delete-room')).toContainText('元には戻せません')
  })
})

test.describe('the operator', () => {
  test.skip(site.external, 'The commands of the operator need access to the database')

  test('deletes many rooms with one command, and only after a second thought', async ({ device }) => {
    const { page } = await device()
    const rooms: string[] = []
    for (let i = 0; i < 10; i++)
      rooms.push((await createRoom(page, `Room ${i}`)).id)
    await expect(operator('delete', ...rooms)).rejects.toThrow('cannot be undone')
    await page.goto(site.room(rooms[0]!))
    await expect(page.getByTestId('enter')).toBeVisible()

    const lines = (await operator('delete', ...rooms, 'nowhere', '--yes')).split('\n')
    expect(lines).toEqual([
      ...rooms.map(id => `${id}: deleted`),
      'nowhere: There is no such room.',
    ])
    await page.reload()
    await expect(page.getByTestId('not-found')).toBeVisible()
  })

  test('reads about a room in the terminal', async ({ device }) => {
    const admin = await device()
    const room = await openRoom(admin, 'Overview')
    const report = await operator('room', room.id)
    expect(report).toMatch(/^Members\s+1 active, 0 invited, 0 suspended$/m)
    expect(report).toMatch(/^Storage\s+0\.0 MB of 50\.0 MB, grows by itself$/m)
    expect(report).toMatch(/^To be warned\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m)
    expect(await operator('capacity', room.id, '80')).toBe('0.0 MB of 80.0 MB are in use.')
    await expect(operator('room', 'nowhere')).rejects.toThrow('There is no such room.')
  })
})
