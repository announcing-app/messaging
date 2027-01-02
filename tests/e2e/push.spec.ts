import type { PushMessage } from '../../src/shared/push.ts'
import type { Device, PushableDevice } from './support/fixtures.ts'
import { expect, test } from './support/fixtures.ts'
import { backToChat, forgetKey, horizontalOverflow, inviteMember, join, openAdmin, openMember, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { picture, sendPictures } from './support/pictures.ts'
import { site } from './support/site.ts'

const PASSPHRASE = 'correct horse battery'

test.skip(site.external, 'A deployed environment cannot reach the push service of the tests')

async function roomWithHana(admin: Device, hana: Device, name: string) {
  const room = await openRoomWithPassphrase(admin, name, PASSPHRASE)
  const link = await inviteMember(admin.page, 'Hana')
  await backToChat(admin.page)
  await join(hana, link, PASSPHRASE)
  return room
}

async function turnOn({ page }: PushableDevice) {
  await page.getByTestId('offer-turn-on').click()
  await expect(page.getByTestId('notification-offer')).toHaveCount(0)
}

test.describe('notifications', () => {
  test('a member who is away is told who wrote what, readable only on their device', async ({ device, pushableDevice, pushServer }) => {
    const admin = await pushableDevice()
    const hana = await device()
    const room = await roomWithHana(admin, hana, 'Dinner')
    await expect(admin.page.getByTestId('notification-offer')).toContainText('Get a notification when someone writes?')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await turnOn(admin)

    await sendMessage(hana.page, 'Everyone here?')
    await expect(admin.page.getByTestId('message-text')).toHaveText('Everyone here?')
    await admin.page.goto('about:blank')
    await sendMessage(hana.page, 'Ramen\nat 7 tonight')
    await expect.poll(() => admin.push.texts()).toEqual(['Dinner | Hana: Ramen at 7 tonight'])
    expect(await admin.push.badge()).toBe(1)
    await sendMessage(hana.page, 'x'.repeat(200))
    await expect.poll(() => admin.push.texts()).toEqual([`Dinner | Hana: ${'x'.repeat(99)}\u2026\n2 unread`])
    await sendPictures(hana.page, [await picture(hana.page)])
    await expect.poll(() => admin.push.texts()).toEqual(['Dinner | Hana sent an image.\n3 unread'])
    expect(await admin.push.badge()).toBe(3)

    const received = pushServer.service.received(admin.push.endpoint!)
    expect(received).toHaveLength(3)
    for (const { text } of received) {
      expect(text).toContain('Dinner')
      expect(text).not.toMatch(/Ramen|xxx|Hana/)
    }
    expect(pushServer.service.problems).toEqual([])

    await admin.page.goto(room.url)
    await expect(admin.page.getByTestId('message').last()).toBeInViewport()
    await expect.poll(() => admin.push.texts()).toEqual([])
    await expect.poll(() => admin.push.badge()).toBe(0)
  })

  test('are turned on and off in the settings, for this device only', async ({ device, pushableDevice, pushServer }) => {
    const admin = await pushableDevice()
    const hana = await device()
    const room = await roomWithHana(admin, hana, 'Switch')
    await admin.page.getByTestId('offer-decline').click()
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)
    await admin.page.reload()
    await expect(admin.page.getByTestId('messages')).toContainText('Hana joined.')
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)

    await admin.page.getByTestId('open-settings').click()
    await expect(admin.page.getByTestId('notifications')).toHaveAttribute('data-state', 'off')
    await admin.page.getByTestId('turn-on-notifications').click()
    await expect(admin.page.getByTestId('notifications-on')).toHaveText('Notifications are on for this device.')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    const endpoint = admin.push.endpoint!
    await admin.page.goto('about:blank')
    await sendMessage(hana.page, 'first')
    await expect.poll(() => admin.push.texts()).toEqual(['Switch | Hana: first'])

    await admin.page.goto(room.url)
    await admin.page.getByTestId('open-settings').click()
    await expect(admin.page.getByTestId('notifications')).toHaveAttribute('data-state', 'on')
    const received = pushServer.service.received(endpoint)
    await admin.page.getByTestId('turn-off-notifications').click()
    await expect(admin.page.getByTestId('notifications')).toHaveAttribute('data-state', 'off')
    expect(await admin.page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0)
    await admin.page.getByTestId('settings-back').click()
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)
    await admin.page.goto('about:blank')
    await sendMessage(hana.page, 'second')
    await admin.page.goto(room.url)
    await expect(admin.page.getByTestId('message').last()).toContainText('second')
    expect(received).toHaveLength(1)
  })

  test('are renewed by opening the room, when the push service has dropped the device', async ({ device, pushableDevice, pushServer }) => {
    const admin = await pushableDevice()
    const hana = await device()
    const room = await roomWithHana(admin, hana, 'Renewal')
    await turnOn(admin)
    const old = admin.push.endpoint!
    await admin.page.goto('about:blank')
    pushServer.service.answer(old, { status: 410 })
    await sendMessage(hana.page, 'lost')
    await expect.poll(() => pushServer.service.planned(old)).toBe(0)
    await admin.page.goto(room.url)
    await expect(admin.page.getByTestId('message').last()).toContainText('lost')
    await expect.poll(() => admin.push.endpoint).not.toBe(old)
    await admin.page.goto('about:blank')
    await sendMessage(hana.page, 'found')
    await expect.poll(() => admin.push.texts()).toEqual(['Renewal | Hana: found'])
  })

  test('open the room when pressed, and replace the one that Safari proposes', async ({ device, pushableDevice, pushServer }) => {
    const admin = await pushableDevice()
    const hana = await device()
    const room = await roomWithHana(admin, hana, 'Pressed')
    await turnOn(admin)
    expect(await admin.push.press()).toEqual(['close', 'focus'])
    await admin.page.goto('about:blank')
    expect(await admin.push.press()).toEqual(['close', 'open /'])

    await sendMessage(hana.page, 'hello')
    await expect.poll(() => admin.push.texts()).toEqual(['Pressed | Hana: hello'])
    const [shown] = await admin.push.shown()
    expect(shown!.options).toMatchObject({ tag: 'messages', renotify: true })
    expect(shown!.options).not.toHaveProperty('navigate')
    const { notification } = JSON.parse(pushServer.service.received(admin.push.endpoint!)[0]!.text) as PushMessage
    expect(notification).toMatchObject({ body: 'New message', navigate: `${room.url}/` })
    await admin.push.propose(notification)
    await expect.poll(async () => (await admin.push.shown()).map(({ title, options }) => ({ title, options }))).toMatchObject([
      {
        title: 'Pressed',
        options: { body: 'Hana: hello', navigate: `${room.url}/` },
      },
    ])
  })

  test('say only that something came, when the device has lost the key', async ({ device, pushableDevice }) => {
    const admin = await pushableDevice()
    const hana = await device()
    const room = await roomWithHana(admin, hana, 'Locked')
    await turnOn(admin)
    await admin.page.goto(`${room.url}/icon.svg`)
    await forgetKey(admin.page)
    await sendMessage(hana.page, 'hello')
    await expect.poll(() => admin.push.texts()).toEqual(['Locked | New message'])
    expect(await admin.push.badge()).toBe(1)
  })

  test('end when the member is suspended or leaves', async ({ pushableDevice, pushServer }) => {
    const admin = await pushableDevice()
    const hana = await pushableDevice()
    await roomWithHana(admin, hana, 'Goodbye')
    await turnOn(hana)
    const registrations = () => hana.page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
    expect(await registrations()).toBe(1)
    await hana.page.getByTestId('open-settings').click()
    await sendMessage(admin.page, 'unread so far')
    await expect.poll(() => hana.push.badge()).toBe(1)
    const received = pushServer.service.received(hana.push.endpoint!)

    await openAdmin(admin.page)
    await openMember(admin.page, 'Hana')
    await admin.page.getByTestId('suspend').click()
    await admin.page.getByTestId('suspend-yes').click()
    await expect(hana.page.getByTestId('enter')).toBeVisible()
    await expect.poll(registrations).toBe(0)
    expect(await hana.push.badge()).toBe(0)
    const before = received.length
    await backToChat(admin.page)
    await sendMessage(admin.page, 'without Hana')
    expect(received).toHaveLength(before)
  })

  test('explain what to do when the browser refuses them', async ({ pushableDevice }) => {
    const admin = await pushableDevice({ answer: 'denied' })
    await openRoomWithPassphrase(admin, 'Refused', PASSPHRASE)
    await backToChat(admin.page)
    await admin.page.getByTestId('offer-turn-on').click()
    await expect(admin.page.getByTestId('notification-offer')).toHaveCount(0)
    await admin.page.getByTestId('open-settings').click()
    await expect(admin.page.getByTestId('notifications')).toContainText('not allowed on this device')
    await expect(admin.page.getByTestId('turn-on-notifications')).toHaveCount(0)
  })

  test('are shown in Japanese', async ({ device, pushableDevice }) => {
    const admin = await device()
    const hana = await pushableDevice({ locale: 'ja-JP' })
    await roomWithHana(admin, hana, 'ごはん')
    await expect(hana.page.getByTestId('notification-offer')).toContainText('書き込みがあったら、通知を受け取りますか?')
    await turnOn(hana)
    await hana.page.goto('about:blank')
    await sendMessage(admin.page, 'ラーメンにします')
    await expect.poll(() => hana.push.texts()).toEqual(['ごはん | メンバー: ラーメンにします'])
    await sendPictures(admin.page, [await picture(admin.page)])
    await expect.poll(() => hana.push.texts()).toEqual(['ごはん | メンバー が画像を送りました。\n未読 2 件'])
  })
})
