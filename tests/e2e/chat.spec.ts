import type { Page } from '@playwright/test'
import type { Device, DeviceOptions } from './support/fixtures.ts'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures.ts'
import { backToChat, createRoom, horizontalOverflow, inviteMember, join, openMember, openRoom, openRoomWithPassphrase, sendMessage, sendMessages } from './support/flows.ts'
import { DEPLOYED, site } from './support/site.ts'
import { storedFiles } from './support/state.ts'

const PASSPHRASE = 'correct horse battery'

async function roomOfTwo(device: (options?: DeviceOptions) => Promise<Device>, name: string, memberName = 'Hana') {
  const admin = await device()
  const room = await openRoomWithPassphrase(admin, name, PASSPHRASE)
  const link = await inviteMember(admin.page, memberName)
  await backToChat(admin.page)
  const member = await device()
  await join(member, link, PASSPHRASE)
  return { admin, member, room }
}

function texts(page: Page) {
  return page.getByTestId('message-text')
}

async function sendAtOnce(page: Page, texts: string[]): Promise<void> {
  await page.getByTestId('message-input').evaluate((input: HTMLTextAreaElement, texts) => {
    for (const text of texts) {
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form!.requestSubmit()
    }
  }, texts)
}

async function scrollBackTo(page: Page, text: string): Promise<void> {
  await expect(async () => {
    await page.getByTestId('messages').evaluate(list => list.scrollTo(0, 0))
    await expect(page.getByText(text, { exact: true })).toBeInViewport({ timeout: 100 })
  }).toPass()
}

test.describe('talking', () => {
  test('two members talk, and each sees who wrote what', DEPLOYED, async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Two of us')
    await expect(admin.page.getByTestId('system-message')).toHaveText('Hana joined.')
    await expect(member.page.getByTestId('system-message')).toHaveText('Hana joined.')
    await expect(member.page.getByTestId('unread-mark')).toHaveCount(0)
    await expect(member.page).toHaveTitle('Two of us')
    await expect(admin.page.getByTestId('chat-empty')).toHaveCount(0)
    await expect(admin.page.getByTestId('send')).toBeDisabled()
    await admin.page.getByTestId('message-input').fill('   ')
    await expect(admin.page.getByTestId('send')).toBeDisabled()

    await sendMessage(admin.page, 'Hello from the owner')
    await expect(admin.page.getByTestId('message-input')).toHaveValue('')
    await expect(admin.page.getByTestId('chat-empty')).toHaveCount(0)
    await expect(texts(member.page)).toHaveText(['Hello from the owner'])
    await expect(member.page.getByTestId('message')).toHaveAttribute('data-mine', 'false')
    await expect(member.page.getByTestId('message-sender')).toHaveText('Owner')
    await expect(admin.page.getByTestId('message')).toHaveAttribute('data-mine', 'true')
    await expect(admin.page.getByTestId('message-sender')).toHaveCount(0)
    await expect(admin.page.getByTestId('day')).toHaveText(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4}$/)

    const input = member.page.getByTestId('message-input')
    await input.fill('Hi!')
    await input.press('Enter')
    await input.pressSequentially('Second line')
    await expect(texts(member.page)).toHaveCount(1)
    await input.press('Control+Enter')
    await expect(texts(admin.page)).toHaveCount(2)
    expect(await texts(admin.page).last().evaluate(element => element.textContent)).toBe('Hi!\nSecond line')
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana')
    await expect(member.page.getByTestId('message').last()).toHaveAttribute('data-mine', 'true')

    await sendMessage(member.page, `${'long'.repeat(80)} https://example.com/${'a'.repeat(120)}`)
    await sendMessage(member.page, 'one more from Hana')
    await expect(admin.page.getByTestId('message-sender')).toHaveCount(1)
    await expect(texts(admin.page)).toHaveCount(4)
    expect(await horizontalOverflow(admin.page)).toBe(0)
    expect(await admin.page.getByTestId('messages').evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)
    await expect(texts(admin.page).last()).toBeInViewport()
  })

  test('a message of more than 5,000 characters cannot be sent', async ({ device }) => {
    const { admin } = await roomOfTwo(device, 'Limits')
    const input = admin.page.getByTestId('message-input')
    await input.fill('x'.repeat(4700))
    await expect(admin.page.getByTestId('counter')).toHaveCount(0)
    await input.fill('x'.repeat(5001))
    await expect(admin.page.getByTestId('counter')).toHaveText('5,001 / 5,000')
    await expect(admin.page.getByTestId('send')).toBeDisabled()
    expect((await input.boundingBox())!.height).toBeLessThanOrEqual(160)
    await input.fill(`  ${'\u{1F600}'.repeat(5000)}  `)
    await expect(admin.page.getByTestId('counter')).toHaveText('5,000 / 5,000')
    await admin.page.getByTestId('send').click()
    await expect(admin.page.getByTestId('message')).toHaveAttribute('data-state', 'sent')
    await expect(input).toHaveValue('')
    expect((await input.boundingBox())!.height).toBeLessThan(60)
  })

  test('the conversation is there after a reload and on a device added later', async ({ device }) => {
    const { admin, member, room } = await roomOfTwo(device, 'Staying')
    await sendMessage(admin.page, 'first')
    await sendMessage(member.page, 'second')
    await sendMessage(admin.page, 'third')

    await admin.page.reload()
    await expect(texts(admin.page)).toHaveText(['first', 'second', 'third'])
    await expect(admin.page.getByTestId('unread-mark')).toHaveCount(0)

    const tablet = await device({ authenticator: member.authenticator })
    await tablet.page.goto(room.url)
    await tablet.page.getByTestId('enter-room').click()
    await expect(texts(tablet.page)).toHaveText(['first', 'second', 'third'])
    await expect(tablet.page.getByTestId('message').nth(1)).toHaveAttribute('data-mine', 'true')
    await sendMessage(tablet.page, 'from the tablet')
    await expect(texts(member.page)).toHaveText([
      'first',
      'second',
      'third',
      'from the tablet',
    ])
    await expect(member.page.getByTestId('message').last()).toHaveAttribute('data-mine', 'true')
  })

  test('earlier messages load when scrolling back', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Long talk')
    const all = Array.from({ length: 60 }, (_, index) => `note ${index + 1}.`)
    await sendMessages(admin.page, all)
    await expect(texts(member.page)).toHaveText(all)

    await member.page.reload()
    await expect(texts(member.page)).toHaveText(all.slice(10))
    await expect(texts(member.page).last()).toBeInViewport()
    await member.page.getByText('note 11.', { exact: true }).scrollIntoViewIfNeeded()
    await expect(texts(member.page)).toHaveText(all)
    await expect(member.page.getByText('note 11.', { exact: true })).toBeInViewport()
    await expect(member.page.getByTestId('jump-latest')).toBeVisible()
    await member.page.getByTestId('jump-latest').click()
    await expect(texts(member.page).last()).toBeInViewport()
    await expect(member.page.getByTestId('jump-latest')).toHaveCount(0)
  })

  test('a long conversation does not pile up on the page, and all of it is there when scrolling back', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Very long talk')
    const all = Array.from({ length: 230 }, (_, index) => `note ${index + 1}.`)
    await sendMessage(admin.page, all[0]!)
    await member.page.getByTestId('message-menu').click()
    await member.page.getByTestId('react').first().click()
    await sendAtOnce(admin.page, all.slice(1, 115))
    await expect(texts(member.page)).toHaveText(all.slice(0, 115))
    await sendAtOnce(member.page, all.slice(115))

    for (const { page } of [admin, member]) {
      await expect(texts(page).last()).toHaveText('note 230.')
      await expect(texts(page).last()).toBeInViewport()
      await expect.poll(() => texts(page).count()).toBeLessThanOrEqual(200)
      await expect(page.getByTestId('reaction')).toHaveCount(0)

      await scrollBackTo(page, 'note 1.')
      await expect(texts(page)).toHaveText(all)
      await expect(page.getByTestId('reaction')).toHaveText(/1$/)

      await page.getByTestId('jump-latest').click()
      await expect(texts(page)).toHaveText(all.slice(-100))
      await expect(texts(page).last()).toBeInViewport()
      await expect(page.getByTestId('jump-latest')).toHaveCount(0)
    }
  })

  test('what arrived while away is marked as new and counted until it is read', async ({ device }) => {
    const { admin, member, room } = await roomOfTwo(device, 'Catching up')
    await sendMessage(member.page, 'see you later')
    await member.page.goto('about:blank')
    const missed = Array.from({ length: 30 }, (_, index) => `missed ${index + 1}.`)
    await sendMessages(admin.page, missed)
    await expect(admin.page).toHaveTitle('Catching up')

    await member.page.goto(room.url)
    await expect(member.page.getByTestId('unread-mark')).toHaveText('New messages')
    await expect(member.page.getByTestId('unread-mark')).toBeInViewport()
    await expect(member.page.getByTestId('message').nth(1)).toContainText('missed 1.')
    await expect(member.page.getByTestId('unread-count')).toHaveText('30')
    await expect(member.page).toHaveTitle('(30) Catching up')

    await member.page.getByTestId('jump-latest').click()
    await expect(member.page.getByTestId('jump-latest')).toHaveCount(0)
    await expect(member.page).toHaveTitle('Catching up')

    await member.page.getByText('missed 1.', { exact: true }).scrollIntoViewIfNeeded()
    await expect(member.page.getByTestId('jump-latest')).toBeVisible()
    await sendMessage(admin.page, 'one more')
    await expect(member.page.getByTestId('unread-count')).toHaveText('1')
    await expect(member.page).toHaveTitle('(1) Catching up')
    await expect(member.page.getByText('missed 1.', { exact: true })).toBeInViewport()

    const tablet = await device({ authenticator: member.authenticator })
    await tablet.page.goto(room.url)
    await tablet.page.getByTestId('enter-room').click()
    await expect(texts(tablet.page).last()).toHaveText('one more')
    await expect(member.page).toHaveTitle('Catching up')
    await expect(member.page.getByTestId('unread-count')).toHaveCount(0)

    await member.page.reload()
    await expect(texts(member.page).last()).toHaveText('one more')
    await expect(member.page.getByTestId('unread-mark')).toHaveCount(0)
  })

  test('what is written while the connection is down arrives once it returns', DEPLOYED, async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Tunnel')
    let down = false
    const open: { close: () => Promise<void> }[] = []
    await member.page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      if (down) {
        void route.close({ code: 4000 })
        return
      }
      const server = route.connectToServer()
      open.push({
        close: async () => {
          await server.close()
          await route.close({ code: 4000 })
        },
      })
    })
    await member.page.reload()
    await expect(member.page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await sendMessage(admin.page, 'before the tunnel')
    await expect(texts(member.page)).toHaveText(['before the tunnel'])

    down = true
    await Promise.all(open.splice(0).map(socket => socket.close()))
    await expect(member.page.getByTestId('reconnecting')).toHaveText('Reconnecting…')
    await sendMessage(admin.page, 'sent while away')
    await member.page.getByTestId('message-input').fill('written in the tunnel')
    await member.page.getByTestId('send').click()
    await expect(member.page.getByTestId('message').last()).toHaveAttribute('data-state', 'sending')
    await expect(member.page.getByTestId('message').last()).toContainText('Sending…')
    await expect(texts(member.page)).toHaveText(['before the tunnel', 'written in the tunnel'])

    down = false
    await member.page.evaluate(() => window.dispatchEvent(new Event('online')))
    const everything = ['before the tunnel', 'sent while away', 'written in the tunnel']
    await expect(texts(member.page)).toHaveText(everything)
    await expect(texts(admin.page)).toHaveText(everything)
    await expect(member.page.getByTestId('reconnecting')).toHaveCount(0)
    await expect(member.page.locator('[data-testid="message"][data-state="sent"]')).toHaveCount(3)

    await member.page.reload()
    await expect(texts(member.page)).toHaveText(everything)
  })

  test('what could not be sent before midnight does not hold up what comes after it', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'New year')
    const { page } = member
    const day = 24 * 60 * 60 * 1000
    await page.clock.setFixedTime(new Date(Date.now() - day))
    let silent = true
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      const server = route.connectToServer()
      route.onMessage((data) => {
        if (!silent || data === 'ping')
          server.send(data)
      })
      server.onMessage(data => route.send(String(data).replaceAll(/"kind":"joined".*?"sentAt":(\d+)/g, (found, at: string) =>
        found.replace(at, String(Number(at) - day)))))
    })
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await page.getByTestId('message-input').fill('See you next year')
    await page.getByTestId('send').click()
    await expect(page.getByTestId('message').last()).toHaveAttribute('data-state', 'sending')
    await sendMessage(admin.page, 'Happy new year')
    await expect(texts(page)).toHaveText(['Happy new year', 'See you next year'])
    await expect(page.getByTestId('day')).toHaveCount(3)
    await sendMessage(admin.page, 'And a good one')
    await expect(texts(page)).toHaveText(['Happy new year', 'And a good one', 'See you next year'])

    silent = false
    await page.reload()
    await expect(texts(page)).toHaveText(['Happy new year', 'And a good one'])
  })

  test('a connection that no longer answers is replaced, and nothing that was written is lost', async ({ device }) => {
    const owner = await device()
    const { page } = owner
    await openRoom(owner, 'Silence')
    await page.clock.install()
    let silent = false
    let connections = 0
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      connections++
      const server = route.connectToServer()
      route.onMessage((data) => {
        if (!silent || data === 'ping')
          server.send(data)
      })
    })
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await sendMessage(page, 'heard')

    silent = true
    await page.getByTestId('message-input').fill('not heard')
    await page.getByTestId('send').click()
    const message = page.getByTestId('message').last()
    await expect(message).toHaveAttribute('data-state', 'sending')
    await page.clock.fastForward(15_000)
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    expect(connections).toBe(1)

    silent = false
    await page.clock.fastForward(5000)
    await page.clock.fastForward(1000)
    await expect(message).toHaveAttribute('data-state', 'sent')
    await expect(texts(page)).toHaveText(['heard', 'not heard'])
    expect(connections).toBe(2)
  })

  test('somebody who wrote too much at once goes on after a while', async ({ device }) => {
    const owner = await device()
    const { page } = owner
    await openRoom(owner, 'Flood')
    await page.clock.install()
    let connections = 0
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      connections++
      const server = route.connectToServer()
      const refuses = connections === 1
      route.onMessage((data) => {
        if (refuses && String(data).startsWith('{"t":"send"'))
          route.send(JSON.stringify({ t: 'closed', reason: 'slow_down' }))
        else
          server.send(data)
      })
    })
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await page.getByTestId('message-input').fill('one too many')
    await page.getByTestId('send').click()
    await expect(page.getByTestId('reconnecting')).toBeVisible()
    await page.clock.fastForward(14_000)
    expect(connections).toBe(1)
    await page.clock.fastForward(12_000)
    await expect(page.getByTestId('message')).toHaveAttribute('data-state', 'sent')
    expect(connections).toBe(2)
  })

  test('a connection that stalls before the room has answered is given up', async ({ device }) => {
    const owner = await device()
    const { page } = owner
    await openRoom(owner, 'Stalled')
    await sendMessage(page, 'still here')
    await page.clock.install()
    const knows: boolean[] = []
    let cut: (() => Promise<void>) | undefined
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      knows.push(new URL(route.url()).searchParams.has('rev'))
      if (knows.length === 1)
        cut = () => route.close({ code: 4000 })
      if (knows.length !== 2 && knows.length !== 3)
        route.connectToServer()
    })
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await cut!()
    await page.clock.fastForward(1000)
    await expect.poll(() => knows).toEqual([false, true])
    await page.clock.fastForward(80_000)
    expect(knows).toHaveLength(2)
    await page.clock.fastForward(11_000)
    await page.clock.fastForward(1000)
    await expect.poll(() => knows).toEqual([false, true, false])
    await page.clock.fastForward(120_000)
    await page.clock.fastForward(5000)
    expect(knows).toHaveLength(3)
    await page.clock.fastForward(56_000)
    await page.clock.fastForward(5000)
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await expect(texts(page)).toHaveText(['still here'])
    expect(knows).toHaveLength(4)
  })

  test('an open page moves on to a new version in a quiet moment, not while somebody is writing', async ({ device }) => {
    const owner = await device()
    const { page } = owner
    await openRoom(owner, 'Versions')
    await page.clock.install()
    let build: string | undefined
    const open: { close: () => Promise<void> }[] = []
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      const server = route.connectToServer()
      server.onMessage((data) => {
        const hello = build !== undefined && String(data).startsWith('{"t":"hello"')
        route.send(hello
          ? JSON.stringify({
              ...JSON.parse(String(data)) as object,
              build,
            })
          : data)
      })
      open.push({
        close: async () => {
          await server.close()
          await route.close({ code: 4000 })
        },
      })
    })
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    let loads = 0
    page.on('load', () => loads++)
    const expectNoReload = async () => {
      await page.clock.fastForward(60_000)
      await page.waitForTimeout(500)
      expect(loads).toBe(0)
    }
    await page.clock.fastForward(60_000)

    build = 'next'
    await page.getByTestId('message-input').fill('half a thought')
    await Promise.all(open.splice(0).map(socket => socket.close()))
    await expect(page.getByTestId('home')).not.toHaveAttribute('data-link', 'open')
    await page.clock.fastForward(5000)
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await expectNoReload()
    await expect(page.getByTestId('message-input')).toHaveValue('half a thought')

    await page.getByTestId('message-input').fill('')
    const opened = page.waitForEvent('filechooser')
    await page.getByTestId('choose-images').click()
    await opened
    await expectNoReload()
    await page.getByTestId('image-input').dispatchEvent('cancel')
    await page.clock.fastForward(60_000)
    await expect.poll(() => loads).toBe(1)
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await page.clock.fastForward(60_000)
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    expect(loads).toBe(1)
  })

  test('what is written is sealed before it leaves the browser, and the server keeps only that', async ({ device }) => {
    const username = `Hana ${randomUUID().slice(0, 18)}`
    const { admin, member } = await roomOfTwo(device, 'Sealed', username)
    const secret = `ひみつの計画 ${randomUUID()}`
    const frames: string[] = []
    const requests: string[] = []
    for (const page of [admin.page, member.page]) {
      page.on('websocket', (socket) => {
        socket.on('framesent', frame => frames.push(String(frame.payload)))
        socket.on('framereceived', frame => frames.push(String(frame.payload)))
      })
      page.on('request', request => requests.push(`${request.url()} ${request.postData() ?? ''}`))
      await page.reload()
      await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    }

    await sendMessage(admin.page, secret)
    await expect(texts(member.page)).toHaveText([secret])
    await member.page.reload()
    await expect(texts(member.page)).toHaveText([secret])

    const sent = frames
      .filter(frame => frame.startsWith('{'))
      .map(frame => JSON.parse(frame) as { t: string, body?: string })
      .find(frame => frame.t === 'send')
    expect(sent?.body).toMatch(/^[\w-]{210}$/)
    expect(frames.filter(frame => frame.includes(sent!.body!)).length).toBeGreaterThanOrEqual(4)
    const forms = [
      secret,
      'ひみつ',
      Buffer.from(secret).toString('base64'),
      Buffer.from(secret).toString('base64url'),
      encodeURIComponent(secret),
    ]
    for (const form of forms) {
      expect(frames.filter(frame => frame.includes(form))).toEqual([])
      expect(requests.filter(request => request.includes(form))).toEqual([])
    }

    test.skip(site.external, 'The files of a deployed environment cannot be read')
    const holds = (needle: Buffer) => storedFiles().filter(({ data }) => data.includes(needle)).map(({ path }) => path)
    await expect.poll(() => holds(Buffer.from(sent!.body!)).length).toBeGreaterThan(0)
    expect(holds(Buffer.from(secret))).toEqual([])
    expect(holds(Buffer.from('ひみつ'))).toEqual([])
    expect(holds(Buffer.from(secret, 'utf16le'))).toEqual([])
    expect(holds(Buffer.from(username))).toEqual([])
  })

  test('a member takes back a message, and an admin deletes what someone else wrote', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Second thoughts')
    await sendMessage(member.page, 'keep this')
    await sendMessage(member.page, 'oops, wrong room')
    await sendMessage(admin.page, 'from the admin')
    await member.page.getByTestId('message').filter({ hasText: 'from the admin' }).getByTestId('message-menu').click()
    await expect(member.page.getByTestId('react')).toHaveCount(6)
    await expect(member.page.getByTestId('delete-message')).toHaveCount(0)

    const mistake = member.page.getByTestId('message').filter({ hasText: 'oops' })
    await mistake.getByTestId('message-menu').click()
    await expect(member.page.getByTestId('delete-message')).toHaveText('Unsend')
    await member.page.getByTestId('delete-message').click()
    await expect(member.page.getByTestId('message-confirm')).toContainText('Unsend this message? It disappears from the room for everyone.')
    expect(await horizontalOverflow(member.page)).toBe(0)
    await member.page.getByTestId('delete-no').click()
    await expect(member.page.getByTestId('message-confirm')).toHaveCount(0)
    await expect(texts(admin.page)).toHaveText(['keep this', 'oops, wrong room', 'from the admin'])

    await mistake.getByTestId('message-menu').click()
    await member.page.getByTestId('delete-message').click()
    await member.page.getByTestId('delete-yes').click()
    const afterUnsend = ['keep this', 'This message was unsent.', 'from the admin']
    await expect(texts(member.page)).toHaveText(afterUnsend)
    await expect(texts(admin.page)).toHaveText(afterUnsend)
    await expect(member.page.getByTestId('message-confirm')).toHaveCount(0)
    await expect(member.page.getByTestId('message-menu')).toHaveCount(2)
    await expect(admin.page.getByTestId('message-menu')).toHaveCount(2)

    await admin.page.getByTestId('message').filter({ hasText: 'keep this' }).getByTestId('message-menu').click()
    await expect(admin.page.getByTestId('delete-message')).toHaveText('Delete')
    await admin.page.getByTestId('delete-message').click()
    await expect(admin.page.getByTestId('message-confirm')).toContainText('Delete this message? It disappears from the room for everyone and cannot be restored.')
    await admin.page.getByTestId('delete-yes').click()
    const afterDelete = ['An admin deleted this message.', 'This message was unsent.', 'from the admin']
    await expect(texts(member.page)).toHaveText(afterDelete)
    await expect(texts(admin.page)).toHaveText(afterDelete)
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana')

    await member.page.reload()
    await expect(texts(member.page)).toHaveText(afterDelete)
    await expect(member.page.getByTestId('message-menu')).toHaveCount(1)
    await expect(member.page.getByText('oops')).toHaveCount(0)
    await expect(member.page.getByText('keep this')).toHaveCount(0)
  })

  test('an admin who has not confirmed a passkey lately does so before deleting', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Moderation')
    await sendMessage(member.page, 'buy cheap watches')
    await expect(texts(admin.page)).toHaveText(['buy cheap watches'])
    let asked = false
    await admin.page.route('**/api/room/messages/delete', async (route) => {
      if (asked) {
        await route.continue()
        return
      }
      asked = true
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'auth_required' }),
      })
    })

    await admin.page.getByTestId('message-menu').click()
    await admin.page.getByTestId('delete-message').click()
    await admin.page.getByTestId('delete-yes').click()
    await expect(admin.page.getByTestId('message-confirm')).toContainText('Confirm with your passkey to delete a message that someone else wrote.')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    admin.authenticator.failNext('NotAllowedError', 'get')
    await admin.page.getByTestId('delete-passkey').click()
    await expect(admin.page.getByTestId('message-notice')).toHaveText('The passkey was not used. Try again.')
    await expect(texts(member.page)).toHaveText(['buy cheap watches'])

    const before = admin.authenticator.operations.length
    await admin.page.getByTestId('delete-passkey').click()
    await expect(texts(member.page)).toHaveText(['An admin deleted this message.'])
    await expect(texts(admin.page)).toHaveText(['An admin deleted this message.'])
    expect(admin.authenticator.operations.slice(before)).toEqual(['get'])
    await expect(admin.page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    await sendMessage(admin.page, 'removed, thanks')
    await expect(texts(member.page)).toHaveText(['An admin deleted this message.', 'removed, thanks'])
  })

  test('a very long word is shown as it was written, also in a link', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Laughter')
    const address = `https://example.com/${'w'.repeat(300)}`
    await sendMessage(member.page, 'w'.repeat(400))
    await sendMessage(member.page, `see ${address} please`)
    await expect(texts(admin.page)).toHaveText([
      'w'.repeat(400),
      `see ${address} please`,
    ])
    await expect(texts(admin.page).getByRole('link')).toHaveAttribute('href', address)
    await expect(texts(admin.page).getByRole('link')).toHaveText(address)
    expect(await horizontalOverflow(admin.page)).toBe(0)
  })

  test('a web address in a message is a link that opens elsewhere, and nothing else is', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Links')
    const text = 'Map: https://example.com/maps?a=1&b=2. Not links: javascript:alert(1) <b>bold</b> example.org'
    await sendMessage(admin.page, text)
    for (const page of [admin.page, member.page]) {
      const message = page.getByTestId('message-text')
      await expect(message).toHaveText(text)
      const link = message.getByRole('link')
      await expect(link).toHaveCount(1)
      await expect(link).toHaveText('https://example.com/maps?a=1&b=2')
      await expect(link).toHaveAttribute('href', 'https://example.com/maps?a=1&b=2')
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      await expect(message.locator('b')).toHaveCount(0)
    }
    await sendMessage(member.page, `https://example.com/${'long-path/'.repeat(30)}`)
    expect(await horizontalOverflow(admin.page)).toBe(0)
    expect(await horizontalOverflow(member.page)).toBe(0)
  })

  test('members react to a message with one emoji each', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Thumbs')
    const frames: string[] = []
    member.page.on('websocket', (socket) => {
      socket.on('framesent', frame => frames.push(String(frame.payload)))
      socket.on('framereceived', frame => frames.push(String(frame.payload)))
    })
    await member.page.reload()
    await sendMessage(admin.page, 'Lunch at noon?')
    await expect(texts(member.page)).toHaveText(['Lunch at noon?'])

    await member.page.getByTestId('message-menu').click()
    await expect(member.page.getByTestId('react')).toHaveText([
      '\u{1F44D}',
      '\u2764\uFE0F',
      '\u{1F602}',
      '\u{1F62E}',
      '\u{1F622}',
      '\u{1F64F}',
    ])
    expect(await horizontalOverflow(member.page)).toBe(0)
    await member.page.getByTestId('react').first().click()
    await expect(member.page.getByTestId('message-panel')).toHaveCount(0)
    await expect(member.page.getByTestId('reaction')).toHaveText('\u{1F44D} 1')
    await expect(member.page.getByTestId('reaction')).toHaveAttribute('aria-pressed', 'true')
    await expect(admin.page.getByTestId('reaction')).toHaveText('\u{1F44D} 1')
    await expect(admin.page.getByTestId('reaction')).toHaveAttribute('aria-pressed', 'false')

    await admin.page.getByTestId('reaction').click()
    await expect(member.page.getByTestId('reaction')).toHaveText('\u{1F44D} 2')
    await expect(admin.page.getByTestId('reaction')).toHaveAttribute('aria-pressed', 'true')

    await member.page.getByTestId('message-menu').click()
    await expect(member.page.getByTestId('react').first()).toHaveAttribute('aria-pressed', 'true')
    await member.page.getByTestId('react').nth(1).click()
    await expect(admin.page.getByTestId('reaction')).toHaveText(['\u{1F44D} 1', '\u2764\uFE0F 1'])
    await expect(member.page.getByTestId('reaction')).toHaveText(['\u{1F44D} 1', '\u2764\uFE0F 1'])

    await member.page.reload()
    await expect(member.page.getByTestId('reaction')).toHaveText(['\u{1F44D} 1', '\u2764\uFE0F 1'])
    await expect(member.page.getByTestId('reaction').nth(1)).toHaveAttribute('aria-pressed', 'true')
    await member.page.getByTestId('reaction').nth(1).click()
    await expect(admin.page.getByTestId('reaction')).toHaveText(['\u{1F44D} 1'])
    await admin.page.getByTestId('reaction').click()
    await expect(member.page.getByTestId('reaction')).toHaveCount(0)
    await expect(member.page).toHaveTitle('Thumbs')

    expect(frames.filter(frame => frame.includes('"t":"react"')).length).toBe(3)
    for (const emoji of ['\u{1F44D}', '\u2764'])
      expect(frames.filter(frame => frame.includes(emoji))).toEqual([])
  })

  test('a suspended member is taken out at once, and what they wrote stays with a mark', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Goodbye')
    await sendMessage(member.page, 'I was here')
    await expect(texts(admin.page)).toHaveText(['I was here'])

    await admin.page.getByTestId('open-admin').click()
    await admin.page.getByTestId('unlock-admin').click()
    await openMember(admin.page, 'Hana')
    await admin.page.getByTestId('suspend').click()
    await admin.page.getByTestId('suspend-yes').click()
    await expect(member.page.getByTestId('enter')).toBeVisible()
    await expect(member.page.getByTestId('home')).toHaveCount(0)
    await expect(member.page).toHaveTitle('Messaging')

    await backToChat(admin.page)
    await expect(texts(admin.page)).toHaveText(['I was here'])
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana Suspended')
    await expect(admin.page.getByTestId('system-message')).toHaveText(['Hana joined.', 'Hana was suspended.'])
    await sendMessage(admin.page, 'still here')
  })

  test('a member who becomes an admin can manage the room without reloading', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Promotion')
    await expect(member.page.getByTestId('open-admin')).toHaveCount(0)
    await admin.page.getByTestId('open-admin').click()
    await admin.page.getByTestId('unlock-admin').click()
    await openMember(admin.page, 'Hana')
    await admin.page.getByTestId('make-admin').click()
    await expect(member.page.getByTestId('open-admin')).toBeVisible()
    await expect(member.page.getByTestId('system-message')).toHaveText(['Hana joined.', 'Hana became an admin.'])
    await admin.page.getByTestId('remove-admin').click()
    await expect(member.page.getByTestId('open-admin')).toHaveCount(0)
    await expect(member.page.getByTestId('system-message')).toHaveText(['Hana joined.', 'Hana became an admin.', 'Hana is no longer an admin.'])
    expect(await horizontalOverflow(member.page)).toBe(0)

    await member.page.getByTestId('open-settings').click()
    await member.page.getByTestId('leave-room').click()
    await member.page.getByTestId('leave-yes').click()
    await expect(member.page.getByTestId('left')).toBeVisible()
    await backToChat(admin.page)
    await expect(admin.page.getByTestId('system-message')).toHaveText([
      'Hana joined.',
      'Hana became an admin.',
      'Hana is no longer an admin.',
      'Hana left.',
    ])
    await admin.page.reload()
    await expect(admin.page.getByTestId('system-message')).toHaveText([
      'Hana joined.',
      'Hana became an admin.',
      'Hana is no longer an admin.',
      'Hana left.',
    ])
  })
})

test.describe('Japanese', () => {
  test('the conversation is shown in Japanese', async ({ device }) => {
    const { page } = await device({ locale: 'ja-JP' })
    await createRoom(page, 'おしゃべり')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('chat-empty')).toContainText('まだ、ほかに誰もいません。')
    await expect(page.getByTestId('open-admin')).toHaveText('管理')
    await expect(page.getByTestId('open-settings')).toHaveText('設定')
    await expect(page.getByTestId('message-input')).toHaveAttribute('placeholder', 'メッセージ')
    await expect(page.getByTestId('send')).toHaveText('送信')
    await sendMessage(page, 'こんにちは')
    await expect(page.getByTestId('day')).toHaveText(/^\d{4}年\d{1,2}月\d{1,2}日\(.\)$/)
    await page.getByTestId('message-menu').click()
    await expect(page.getByRole('group', { name: 'リアクション' })).toBeVisible()
    await page.getByTestId('react').first().click()
    await expect(page.getByTestId('reaction')).toHaveText('\u{1F44D} 1')
    await page.getByTestId('message-menu').click()
    await page.getByTestId('delete-message').click()
    await expect(page.getByTestId('message-confirm')).toContainText('このメッセージの送信を取り消しますか? 全員の Room から消えます。')
    await expect(page.getByTestId('delete-yes')).toHaveText('送信を取り消す')
    await expect(page.getByTestId('delete-no')).toHaveText('やめる')
    await page.getByTestId('delete-yes').click()
    await expect(page.getByTestId('message-text')).toHaveText('送信が取り消されました。')
    await expect(page.getByTestId('reaction')).toHaveCount(0)
    await page.getByTestId('message-input').fill('あ'.repeat(5001))
    await expect(page.getByTestId('counter')).toHaveText('5,001 / 5,000')
    expect(await horizontalOverflow(page)).toBe(0)
  })
})
