import type { Page } from '@playwright/test'
import type { ChatMessage, ServerFrame } from '../../src/shared/chat.ts'
import { encodeUserHandle, newUserId } from '../../src/shared/handle.ts'
import { expect, test } from './support/fixtures.ts'
import { backToChat, forgetKey, inviteMember, join, openAdmin, openRoom, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { picture, sendPictures } from './support/pictures.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

async function alterFrames(page: Page, alter: (frame: ServerFrame) => ServerFrame[]): Promise<void> {
  await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
    route.connectToServer().onMessage((data) => {
      const text = String(data)
      if (!text.startsWith('{'))
        return route.send(text)
      for (const frame of alter(JSON.parse(text) as ServerFrame))
        route.send(JSON.stringify(frame))
    })
  })
}

test.describe('a browser does not take the word of the server', () => {
  test('for where a room has moved to', async ({ device }) => {
    const visitor = await device()
    const { page } = visitor
    const visited: string[] = []
    page.on('request', request => visited.push(new URL(request.url()).host))
    for (const label of [
      'elsewhere.example/',
      'a@elsewhere.example',
      'elsewhere.example#',
      '',
    ]) {
      await page.route('**/api/site', route => route.fulfill({
        json: { kind: 'moved', label },
      }))
      await page.goto(`${site.room('k7m2p9xq')}/#invite=${'s'.repeat(43)}`)
      await expect(page.getByTestId('load-failed'), label).toBeVisible()
      await page.unroute('**/api/site')
      await page.goto('about:blank')
    }
    expect([
      ...new Set(visited),
    ]).toEqual([new URL(site.room('k7m2p9xq')).host])
  })

  test('for having moved away from the base domain, or for being somewhere else', async ({ device }) => {
    const { page } = await device()
    const visited: string[] = []
    page.on('request', request => visited.push(new URL(request.url()).host))
    const room = {
      kind: 'room',
      roomId: 'k7m2p9xq',
      session: null,
      legal: { terms: null, privacy: null },
    }
    for (const [address, answer] of [
      [
        site.base,
        { kind: 'moved', label: 'elsewhere' },
      ],
      [site.base, room],
      [
        site.room('k7m2p9xq'),
        {
          ...room,
          kind: 'base',
        },
      ],
    ] as const) {
      await page.route('**/api/site', route => route.fulfill({ json: answer }))
      await page.goto(address)
      await expect(page.getByTestId('load-failed'), `${answer.kind} at ${address}`).toBeVisible()
      await page.unroute('**/api/site')
      await page.goto('about:blank')
    }
    expect(new Set(visited)).toEqual(new Set([new URL(site.base).host, new URL(site.room('k7m2p9xq')).host]))
  })

  test('for whom a new passkey belongs to', async ({ device }) => {
    const phone = await device()
    const room = await openRoom(phone, 'Name tags')
    const laptop = await device({
      hybrid: [phone.authenticator],
    })
    const { page } = laptop
    await page.goto(room.url)
    await page.getByTestId('enter-room').click()
    await page.getByTestId('open-settings').click()
    await page.route('**/api/room/passkeys/options', async (route) => {
      const answer = await (await route.fetch()).json() as { userId: string, options: { user: object } }
      const userId = newUserId()
      await route.fulfill({
        json: {
          ...answer,
          userId,
          options: {
            ...answer.options,
            user: {
              ...answer.options.user,
              id: encodeUserHandle({ roomId: room.id, userId }),
            },
          },
        },
      })
    })
    await page.getByTestId('add-passkey').click()
    await expect(page.getByTestId('notice')).toBeVisible()
    await expect(page.getByTestId('passkey-count')).toHaveText('Passkeys registered: 1 of 5')
    expect(laptop.authenticator.operations).toEqual([])
  })

  test('for the address of a legal document', async ({ device }) => {
    const { page } = await device()
    await page.route('**/api/site', async (route) => {
      const answer = await (await route.fetch()).json() as object
      await route.fulfill({
        json: {
          ...answer,
          legal: { terms: 'javascript:alert(1)', privacy: 'https://example.org/privacy' },
        },
      })
    })
    await page.goto(site.base)
    await expect(page.getByTestId('legal').getByRole('link')).toHaveText(['Privacy policy'])
  })

  test('for who wrote a message, sent an image or reacted', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Who said what', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    const other = await inviteMember(admin.page, 'Ben')
    await backToChat(admin.page)
    const hana = await device()
    await join(hana, link, PASSPHRASE)
    const ben = await device()
    await join(ben, other, PASSPHRASE)
    const senders = new Map<string, string>()
    const claim = (message: ChatMessage): ChatMessage => ({
      ...message,
      sender: message.sender && (senders.get(message.sender) ?? message.sender),
      rev: message.rev + 1000,
    })
    await alterFrames(ben.page, (frame) => {
      if (frame.t === 'hello') {
        const [owner, hana] = frame.members.map(member => member.userId)
        senders.set(hana!, owner!)
      }
      return frame.t === 'message' && frame.message.sender !== null
        ? [
            frame,
            {
              t: 'message',
              message: claim(frame.message),
            },
          ]
        : [frame]
    })
    await ben.page.reload()
    await expect(ben.page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await sendMessage(hana.page, 'It was me.')
    await expect(ben.page.getByTestId('message-sender').last()).toHaveText('Owner')
    await expect(ben.page.getByTestId('message-text').last()).toHaveText('This message cannot be read.')

    await sendPictures(hana.page, [await picture(hana.page)])
    await expect(ben.page.getByTestId('message').last().getByTestId('message-text')).toHaveText('This message cannot be read.')
    await expect(ben.page.getByTestId('message-image')).toHaveCount(0)
  })

  test('for when a message was written', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Old news', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    await backToChat(admin.page)
    const hana = await device()
    await join(hana, link, PASSPHRASE)
    await sendMessage(hana.page, 'Sent at once')
    await expect(admin.page.getByTestId('message-written')).toHaveCount(0)

    await hana.page.clock.setFixedTime(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000))
    await sendMessage(hana.page, 'Yes, please do.')
    const late = admin.page.getByTestId('message').filter({ hasText: 'Yes, please do.' })
    await expect(late.getByTestId('message-written')).toHaveText(/^Written \w{3} \d{1,2}, 20\d\d, /)
    await expect(admin.page.getByTestId('message-written')).toHaveCount(1)
  })

  test('for who is sitting in front of it', async ({ device }) => {
    const owner = await device()
    await openRoom(owner, 'Mirror')
    await owner.page.route('**/api/site', async (route) => {
      const answer = await (await route.fetch()).json() as { session: object }
      await route.fulfill({
        json: {
          ...answer,
          session: { ...answer.session, userId: 'AAECAwQFBgcICQoLDA0ODw' },
        },
      })
    })
    await owner.page.reload()
    await expect(owner.page.getByTestId('enter')).toBeVisible()
  })
})

test.describe('two people at one computer', () => {
  test('each see their own room, also in a tab that slept through the change', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Kitchen', PASSPHRASE)
    const forHana = await inviteMember(admin.page, 'Hana')
    const forBen = await inviteMember(admin.page, 'Ben')
    const shared = await device()
    await join(shared, forHana, PASSPHRASE)
    const sleeping = shared.page
    let asleep = false
    const open: { close: () => Promise<void> }[] = []
    await sleeping.routeWebSocket(/\/api\/room\/socket/, (route) => {
      if (asleep)
        return void route.close({ code: 4000 })
      const server = route.connectToServer()
      open.push({
        close: async () => {
          await server.close()
          await route.close({ code: 4000 })
        },
      })
    })
    await sleeping.reload()
    await expect(sleeping.getByTestId('home')).toHaveAttribute('data-link', 'open')
    asleep = true
    await Promise.all(open.splice(0).map(socket => socket.close()))

    const awake = await shared.context.newPage()
    await awake.goto(forBen)
    await expect(awake.getByTestId('clash')).toContainText('In this browser, Hana is in this room.')
    await awake.getByTestId('clash-stay').click()
    await expect(awake.getByTestId('home')).toBeVisible()
    expect(new URL(awake.url()).hash).toBe('')

    await awake.goto('about:blank')
    await awake.goto(forBen)
    await awake.getByTestId('clash-change').click()
    await awake.getByTestId('passphrase').fill(PASSPHRASE)
    await awake.getByTestId('check-passphrase').click()
    await awake.getByTestId('create-passkey').click()
    await sendMessage(awake, 'Ben was here')
    expect(shared.authenticator.credentials()).toHaveLength(2)

    asleep = false
    await sleeping.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(sleeping.getByTestId('message').filter({ hasText: 'Ben was here' })).toHaveAttribute('data-mine', 'true')

    await awake.goto('about:blank')
    await awake.goto(forHana)
    await expect(awake.getByTestId('home')).toBeVisible()
  })

  test('are told apart also when the browser has lost the key of the first', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Tablet', PASSPHRASE)
    const forHana = await inviteMember(admin.page, 'Hana')
    const forBen = await inviteMember(admin.page, 'Ben')
    const { page, authenticator } = await device()
    await join({
      page,
      authenticator,
      context: page.context(),
    }, forHana, PASSPHRASE)
    await page.goto('about:blank')
    await page.goto(forBen)
    await expect(page.getByTestId('clash')).toBeVisible()
    await forgetKey(page)
    await page.reload()
    await expect(page.getByTestId('clash')).toContainText('another member is in this room')
    await page.getByTestId('clash-stay').click()
    await expect(page.getByTestId('enter')).toContainText('Enter Tablet')
    expect(new URL(page.url()).hash).toBe('')

    await page.goto('about:blank')
    await page.goto(forBen)
    await page.getByTestId('clash-change').click()
    await page.getByTestId('passphrase').fill(PASSPHRASE)
    await page.getByTestId('check-passphrase').click()
    await page.getByTestId('create-passkey').click()
    await sendMessage(page, 'Ben was here')
    expect(authenticator.credentials()).toHaveLength(2)
  })

  test('are told apart also while entry is paused', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Lobby', PASSPHRASE)
    const forHana = await inviteMember(admin.page, 'Hana')
    const forBen = await inviteMember(admin.page, 'Ben')
    const { page, authenticator } = await device()
    await join({
      page,
      authenticator,
      context: page.context(),
    }, forHana, PASSPHRASE)
    await admin.page.getByTestId('pause-joining').click()
    await expect(admin.page.getByTestId('resume-joining')).toBeVisible()
    await page.goto('about:blank')
    await page.goto(forBen)
    await expect(page.getByTestId('clash')).toContainText('In this browser, Hana is in this room.')
  })

  test('are told apart later when the invitation could not be looked up at once', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Train', PASSPHRASE)
    const forHana = await inviteMember(admin.page, 'Hana')
    const forBen = await inviteMember(admin.page, 'Ben')
    const { page, authenticator } = await device()
    await join({
      page,
      authenticator,
      context: page.context(),
    }, forHana, PASSPHRASE)
    await page.goto('about:blank')
    await page.route('**/api/room/invite/peek', route => route.abort())
    await page.goto(forBen)
    await expect(page.getByTestId('home')).toBeVisible()
    expect(page.url()).toBe(forBen)
    await page.unroute('**/api/room/invite/peek')
    await page.getByTestId('open-settings').click()
    await page.getByTestId('sign-out-here').click()
    await page.getByTestId('passphrase').fill(PASSPHRASE)
    await page.getByTestId('check-passphrase').click()
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('home')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('')
  })

  test('can sign out of it', async ({ device }) => {
    const admin = await device()
    const room = await openRoom(admin, 'Library')
    const { page, authenticator } = admin
    await page.getByTestId('open-settings').click()
    await page.getByTestId('sign-out-here').click()
    await expect(page.getByTestId('enter')).toBeVisible()
    await page.goto(room.url)
    await expect(page.getByTestId('enter')).toBeVisible()
    expect(authenticator.credentials()).toHaveLength(1)
    await page.getByTestId('enter-room').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await openAdmin(page)
    await page.getByTestId('open-member').click()
    await expect(page.getByTestId('device')).toHaveCount(1)
  })
})
