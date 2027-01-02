import type { Page } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { expect, test } from './support/fixtures.ts'
import { backToChat, createRoom, horizontalOverflow, inviteMember, join, openAdmin, openMember, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { picture } from './support/pictures.ts'

const PASSPHRASE = 'correct horse battery'

async function pixels(page: Page) {
  return await page.locator('img[data-testid="avatar"]').first().evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const at = (x: number) => [
      ...context.getImageData(x, canvas.height / 2, 1, 1).data.slice(0, 3),
    ]
    return {
      width: canvas.width,
      height: canvas.height,
      left: at(16),
      right: at(canvas.width - 16),
    }
  })
}

async function openSettings(page: Page) {
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('display-name')).toBeEnabled()
}

async function closeSettings(page: Page) {
  await page.getByTestId('settings-back').click()
  await expect(page.getByTestId('settings')).toHaveCount(0)
}

test.describe('profile', () => {
  test('a member chooses a display name and a picture, and the others see them at once', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Faces', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    await backToChat(admin.page)
    const member = await device()
    await join(member, link, PASSPHRASE)
    const sent: string[] = []
    member.page.on('request', request => sent.push(`${request.url()} ${request.postData() ?? ''}`))
    member.page.on('websocket', (socket) => {
      socket.on('framesent', frame => sent.push(String(frame.payload)))
      socket.on('framereceived', frame => sent.push(String(frame.payload)))
    })
    await member.page.reload()

    await sendMessage(admin.page, 'Hello')
    await sendMessage(member.page, 'Hi')
    await expect(member.page.getByTestId('message-sender')).toHaveText('Owner')
    await expect(member.page.getByTestId('avatar')).toHaveText('O')
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana')
    await expect(admin.page.getByTestId('avatar')).toHaveText('H')
    await expect(admin.page.getByTestId('message').filter({ hasText: 'Hello' }).getByTestId('avatar')).toHaveCount(0)
    expect(await horizontalOverflow(admin.page)).toBe(0)

    await openSettings(member.page)
    const profile = member.page.getByTestId('profile')
    await expect(profile.getByRole('heading')).toHaveText('Profile')
    await expect(member.page.getByLabel('Display name')).toHaveValue('')
    await expect(profile.getByTestId('avatar')).toHaveText('H')
    await expect(member.page.getByTestId('remove-picture')).toHaveCount(0)
    expect(await horizontalOverflow(member.page)).toBe(0)

    await member.page.getByTestId('display-name').fill('x'.repeat(41))
    await member.page.getByTestId('save-display-name').click()
    await expect(profile.getByTestId('notice')).toHaveText('Enter a display name of up to 40 characters.')

    await member.page.getByTestId('display-name').fill('  Yamada   Hanako ')
    await member.page.getByTestId('save-display-name').click()
    await expect(member.page.getByTestId('profile-saved')).toHaveText('Saved.')
    await expect(member.page.getByTestId('display-name')).toHaveValue('Yamada Hanako')
    await expect(profile.getByTestId('avatar')).toHaveText('Y')
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Yamada Hanako Hana')
    await expect(admin.page.getByTestId('message-username')).toHaveText('Hana')
    await expect(admin.page.getByTestId('avatar')).toHaveText('Y')
    await expect(admin.page.getByTestId('system-message')).toHaveText('Yamada Hanako (Hana) joined.')

    await member.page.getByTestId('picture-input').setInputFiles(await picture(member.page))
    await expect(member.page.getByTestId('profile-saved')).toHaveText('Saved.')
    await expect(member.page.getByTestId('remove-picture')).toBeVisible()
    await expect(profile.locator('img[data-testid="avatar"]')).toBeVisible()
    await expect(admin.page.locator('img[data-testid="avatar"]')).toBeVisible()
    const seen = await pixels(admin.page)
    expect(seen.width).toBe(128)
    expect(seen.height).toBe(128)
    expect(seen.left[0]).toBeGreaterThan(200)
    expect(seen.left[2]).toBeLessThan(60)
    expect(seen.right[0]).toBeLessThan(60)
    expect(seen.right[2]).toBeGreaterThan(200)

    await member.page.getByTestId('picture-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a picture'),
    })
    await expect(profile.getByTestId('notice')).toHaveText('This picture could not be used. Choose another one.')
    await expect(profile.locator('img[data-testid="avatar"]')).toBeVisible()

    await member.page.reload()
    await expect(member.page.getByTestId('message').filter({ hasText: 'Hello' }).getByTestId('avatar')).toHaveText('O')
    await openSettings(member.page)
    await expect(member.page.getByTestId('display-name')).toHaveValue('Yamada Hanako')
    await expect(profile.locator('img[data-testid="avatar"]')).toBeVisible()

    await admin.page.reload()
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Yamada Hanako Hana')
    await expect(admin.page.locator('img[data-testid="avatar"]')).toBeVisible()

    await member.page.getByTestId('remove-picture').click()
    await expect(member.page.getByTestId('remove-picture')).toHaveCount(0)
    await expect(admin.page.getByTestId('avatar')).toHaveText('Y')
    await member.page.getByTestId('display-name').fill(' ')
    await member.page.getByTestId('save-display-name').click()
    await expect(member.page.getByTestId('profile-saved')).toBeVisible()
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana')
    await expect(admin.page.getByTestId('avatar')).toHaveText('H')
    await closeSettings(member.page)
    await expect(member.page.getByTestId('message-input')).toBeVisible()

    expect(sent.some(entry => entry.includes('/api/room/profile'))).toBe(true)
    expect(sent.filter(entry => /Yamada|Hanako/.test(entry))).toEqual([])
  })

  test('a member who takes the name of another is told apart by their own', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Two owners', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    await backToChat(admin.page)
    const member = await device()
    await join(member, link, PASSPHRASE)
    await sendMessage(member.page, 'I am the owner')
    await openSettings(member.page)
    await member.page.getByTestId('display-name').fill('Owner')
    await member.page.getByTestId('save-display-name').click()
    await expect(member.page.getByTestId('profile-saved')).toBeVisible()
    await expect(admin.page.getByTestId('message-username')).toHaveText('Hana')
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Owner Hana')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('member').nth(1)).toContainText('Hana')
    await expect(admin.page.getByTestId('member').nth(1).getByTestId('shown-as')).toHaveText('Shown as Owner')
  })

  test('what a former member chose can be taken out of the room', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Gone', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Mallory')
    await backToChat(admin.page)
    const member = await device()
    await join(member, link, PASSPHRASE)
    await sendMessage(member.page, 'Look at me')
    await openSettings(member.page)
    await expect(member.page.getByTestId('choose-picture')).toBeEnabled()
    await member.page.getByTestId('display-name').fill('Rude')
    await member.page.getByTestId('save-display-name').click()
    await expect(member.page.getByTestId('profile-saved')).toBeVisible()
    await member.page.getByTestId('picture-input').setInputFiles(await picture(member.page))
    await expect(admin.page.locator('img[data-testid="avatar"]')).toBeVisible()
    await member.page.getByTestId('leave-room').click()
    await member.page.getByTestId('leave-yes').click()
    await expect(member.page.getByTestId('left')).toBeVisible()

    await expect(admin.page.getByTestId('message-sender')).toHaveText('Rude Mallory Suspended')
    await openAdmin(admin.page)
    await openMember(admin.page, 'Mallory')
    await admin.page.getByTestId('clear-profile').click()
    await expect(admin.page.getByTestId('clear-profile')).toHaveCount(0)
    await admin.page.getByTestId('member-back').click()
    await backToChat(admin.page)
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Mallory Suspended')
    await expect(admin.page.getByTestId('message').getByTestId('avatar')).toHaveText('M')
  })

  test('the owner replaces the name given at the start with a display name', async ({ device }) => {
    const admin = await device()
    await openRoomWithPassphrase(admin, 'Named', PASSPHRASE)
    const link = await inviteMember(admin.page, 'Hana')
    await backToChat(admin.page)
    const member = await device()
    await join(member, link, PASSPHRASE)
    await sendMessage(admin.page, 'Welcome')
    await expect(member.page.getByTestId('message-sender')).toHaveText('Owner')

    await openSettings(admin.page)
    await expect(admin.page.getByTestId('profile').getByTestId('avatar')).toHaveText('O')
    await admin.page.getByTestId('display-name').fill('\u9234\u6728')
    await admin.page.getByTestId('display-name').press('Enter')
    await expect(admin.page.getByTestId('profile-saved')).toBeVisible()
    await expect(member.page.getByTestId('message-sender')).toHaveText('\u9234\u6728 Owner')
    await expect(member.page.getByTestId('avatar')).toHaveText('\u9234')
  })
})

test.describe('Japanese', () => {
  test('the profile is shown in Japanese', async ({ device }) => {
    const { page } = await device({ locale: 'ja-JP' })
    await createRoom(page, 'プロフィール')
    await page.getByTestId('create-passkey').click()
    await openSettings(page)
    const profile = page.getByTestId('profile')
    await expect(profile.getByRole('heading')).toHaveText('プロフィール')
    await expect(profile).toContainText('表示名と画像は、この Room のメンバーに表示されます。')
    await expect(page.getByLabel('表示名')).toBeVisible()
    await expect(page.getByTestId('choose-picture')).toHaveText('画像を選ぶ')
    await expect(page.getByTestId('save-display-name')).toHaveText('表示名を保存')
    await page.getByTestId('display-name').fill('あ'.repeat(41))
    await page.getByTestId('save-display-name').click()
    await expect(profile.getByTestId('notice')).toHaveText('表示名は 40 文字以内で入力してください。')
    await page.getByTestId('display-name').fill('はなこ')
    await page.getByTestId('save-display-name').click()
    await expect(page.getByTestId('profile-saved')).toHaveText('保存しました。')
    await page.getByTestId('picture-input').setInputFiles(await picture(page))
    await expect(page.getByTestId('remove-picture')).toHaveText('画像を削除')
    expect(await horizontalOverflow(page)).toBe(0)
  })
})
