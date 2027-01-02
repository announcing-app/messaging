import type { Page } from '@playwright/test'
import type { RejectReason } from '../../src/shared/chat.ts'
import type { Device, DeviceOptions } from './support/fixtures.ts'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures.ts'
import { backToChat, createRoom, horizontalOverflow, inviteMember, join, openAdmin, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { fileOf, keepFiles, look, picture, sendPictures, withExif } from './support/pictures.ts'
import { DEPLOYED, site } from './support/site.ts'
import { storedFiles } from './support/state.ts'

const PASSPHRASE = 'correct horse battery'
const SIDES: [number, number][] = [
  [0.1, 0.5],
  [0.9, 0.5],
]
const ENDS: [number, number][] = [
  [0.5, 0.1],
  [0.5, 0.9],
]

async function roomOfTwo(device: (options?: DeviceOptions) => Promise<Device>, name: string) {
  const admin = await device()
  await keepFiles(admin.context)
  const room = await openRoomWithPassphrase(admin, name, PASSPHRASE)
  const link = await inviteMember(admin.page, 'Hana')
  await backToChat(admin.page)
  const member = await device()
  await join(member, link, PASSPHRASE)
  return { admin, member, room }
}

function images(page: Page) {
  return page.getByTestId('message-image')
}

async function openImages(page: Page) {
  await page.getByTestId('open-images').click()
  await expect(page.getByTestId('images')).toBeVisible()
}

test.describe('images', () => {
  test('a member sends images, and the others see them, small and large', DEPLOYED, async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Pictures')
    await sendMessage(admin.page, 'Show me')
    await sendPictures(member.page, [
      await picture(member.page),
      await picture(member.page, { width: 300, height: 1200 }),
    ])
    await expect(images(admin.page)).toHaveCount(2)
    await expect(admin.page.getByTestId('message-sender')).toHaveText('Hana')
    await expect(images(admin.page).last()).toBeInViewport()
    await expect(images(admin.page).getByTestId('thumbnail')).toHaveCount(2)
    expect(await look(images(admin.page).first().getByTestId('thumbnail'), SIDES)).toEqual({
      width: 400,
      height: 200,
      colors: ['red', 'blue'],
    })
    const tall = (await images(admin.page).last().boundingBox())!
    expect(tall.height).toBeLessThan(300)
    for (const { page } of [admin, member])
      expect(await horizontalOverflow(page)).toBe(0)

    await images(admin.page).first().click()
    const viewer = admin.page.getByTestId('viewer')
    await expect(viewer).toHaveAttribute('data-full', 'true')
    expect(await look(viewer.getByTestId('viewer-image'), SIDES)).toEqual({
      width: 400,
      height: 200,
      colors: ['red', 'blue'],
    })
    await viewer.getByTestId('viewer-close').click()
    await expect(viewer).toHaveCount(0)

    await admin.page.getByTestId('message').last().getByTestId('message-menu').click()
    await admin.page.getByTestId('react').first().click()
    await expect(member.page.getByTestId('reaction')).toHaveText('\u{1F44D} 1')

    await member.page.reload()
    await expect(images(member.page).getByTestId('thumbnail')).toHaveCount(2)
    await member.page.getByTestId('message').last().getByTestId('message-menu').click()
    await member.page.getByTestId('delete-message').click()
    await member.page.getByTestId('delete-yes').click()
    for (const { page } of [admin, member]) {
      await expect(images(page)).toHaveCount(1)
      await expect(page.getByTestId('message-text').last()).toHaveText('This message was unsent.')
    }
  })

  test('a large image is reduced, turned upright, and loses what the camera wrote into it', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Camera')
    const place = `35.6586,139.7454 ${randomUUID()}`
    const photo = await picture(member.page, { width: 3000, height: 1500, type: 'image/jpeg' })
    photo.buffer = withExif(photo.buffer, place, 6)
    expect(photo.buffer.includes(place)).toBe(true)
    await sendPictures(member.page, [photo])

    await expect(images(admin.page).getByTestId('thumbnail')).toHaveCount(1)
    expect(await look(images(admin.page).getByTestId('thumbnail'), ENDS)).toEqual({
      width: 240,
      height: 480,
      colors: ['red', 'blue'],
    })
    await images(admin.page).click()
    await expect(admin.page.getByTestId('viewer')).toHaveAttribute('data-full', 'true')
    const full = admin.page.getByTestId('viewer-image')
    expect(await look(full, ENDS)).toEqual({
      width: 1024,
      height: 2048,
      colors: ['red', 'blue'],
    })
    const { type, bytes } = await fileOf(full)
    expect(type).toBe('image/webp')
    expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP')
    expect(bytes.includes(place)).toBe(false)
    expect(bytes.includes('EXIF')).toBe(false)
  })

  test('a browser that answers a request for WebP with PNG sends JPEG', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Safari')
    await member.page.addInitScript(() => {
      const { toBlob } = HTMLCanvasElement.prototype
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        toBlob.call(this, callback, type === 'image/webp'
          ? 'image/png'
          : type, quality)
      }
    })
    await member.page.reload()
    await sendPictures(member.page, [await picture(member.page)])
    await images(admin.page).click()
    await expect(admin.page.getByTestId('viewer')).toHaveAttribute('data-full', 'true')
    for (const image of [
      admin.page.getByTestId('viewer-image'),
      images(admin.page).getByTestId('thumbnail'),
    ]) {
      const { type, bytes } = await fileOf(image)
      expect(type).toBe('image/jpeg')
      expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8')
    }
  })

  test('an image is sealed before it leaves the browser, and the server keeps only that', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Sealed pictures')
    const uploads: Buffer[] = []
    member.page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/room/images'))
        uploads.push(request.postDataBuffer() ?? Buffer.alloc(0))
    })
    const downloads: Promise<Buffer>[] = []
    admin.page.on('response', (response) => {
      if (/\/api\/room\/images\/[\w-]{22}$/.test(response.url()))
        downloads.push(response.body())
    })
    await sendPictures(member.page, [
      await picture(member.page, { width: 1200, height: 1200, noise: true }),
    ])
    await images(admin.page).click()
    await expect(admin.page.getByTestId('viewer')).toHaveAttribute('data-full', 'true')
    const { bytes } = await fileOf(admin.page.getByTestId('viewer-image'))
    const [sealed] = await Promise.all(downloads)
    expect(bytes.length).toBeGreaterThan(50_000)
    expect(sealed!.length).toBe(bytes.length + 29)
    expect(uploads).toHaveLength(1)

    const pieces = (data: Buffer) => Array.from({ length: 8 }, (_, index) => {
      const start = Math.floor(data.length * (index + 1) / 10)
      return data.subarray(start, start + 24)
    })
    expect(sealed!.length).toBeLessThanOrEqual(1_000_000)
    expect(pieces(bytes).filter(piece => sealed!.includes(piece))).toEqual([])
    expect(pieces(bytes).filter(piece => uploads[0]!.includes(piece))).toEqual([])
    expect(bytes.includes('WEBPVP8')).toBe(true)
    expect(uploads[0]!.includes('WEBPVP8')).toBe(false)

    test.skip(site.external, 'The files of a deployed environment cannot be read')
    const found = (image: Buffer) => {
      const files = storedFiles()
      return pieces(image).filter(piece => files.some(({ data }) => data.includes(piece))).length
    }
    await expect.poll(() => found(sealed!)).toBeGreaterThan(4)
    expect(found(bytes)).toBe(0)
  })

  test('an image that could not be sent says why, and can be sent again', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Trouble')
    const { page } = member
    const problem = page.getByTestId('message-problem')
    const input = page.getByTestId('image-input')

    await input.setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a picture'),
    })
    await expect(problem).toContainText('This image could not be used.')
    await expect(page.getByTestId('retry')).toHaveCount(0)
    await page.getByTestId('discard').click()
    await expect(images(page)).toHaveCount(0)

    await page.route('**/api/room/images', route => route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'storage_full' }),
    }))
    await input.setInputFiles(await picture(page))
    await expect(problem).toContainText('Not sent. This room\'s storage is full.')
    expect(await horizontalOverflow(page)).toBe(0)
    await expect(images(page).getByTestId('thumbnail')).toHaveCount(1)
    await sendMessage(page, 'text still works')

    await page.unroute('**/api/room/images')
    await page.route('**/api/room/images', route => route.abort())
    await page.getByTestId('retry').click()
    await expect(problem).toContainText('This message was not sent.')
    await page.unroute('**/api/room/images')
    await page.route('**/api/room/images', route => route.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'slow_down' }),
    }))
    await page.getByTestId('retry').click()
    await expect(problem).toContainText('This message was not sent.')
    await expect(images(admin.page)).toHaveCount(0)
    await page.unroute('**/api/room/images')
    await page.getByTestId('retry').click()
    await expect(problem).toHaveCount(0)
    await expect(images(admin.page).getByTestId('thumbnail')).toHaveCount(1)
    await expect(page.locator('[data-testid="message"][data-state="sent"]')).toHaveCount(2)
  })

  test('an image chosen while offline is sent once the connection returns', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Tunnel')
    const { page } = member
    const open: { close: () => Promise<void> }[] = []
    let down = false
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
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
    await page.reload()
    await expect(page.getByTestId('home')).toHaveAttribute('data-link', 'open')
    const file = await picture(page)

    down = true
    await page.route('**/api/room/images', route => route.abort())
    await Promise.all(open.splice(0).map(socket => socket.close()))
    await expect(page.getByTestId('reconnecting')).toBeVisible()
    await page.getByTestId('image-input').setInputFiles(file)
    await expect(page.getByTestId('message-problem')).toBeVisible()

    down = false
    await page.unroute('**/api/room/images')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByTestId('message').last()).toHaveAttribute('data-state', 'sent')
    await expect(images(page)).toHaveCount(1)
    await expect(images(admin.page).getByTestId('thumbnail')).toHaveCount(1)
  })
})

test.describe('the list of images', () => {
  test('a member deletes several of their own, and an admin anyone\'s', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Album')
    await openImages(member.page)
    await expect(member.page.getByTestId('images-empty')).toHaveText('No images yet.')
    await member.page.getByTestId('images-back').click()
    await sendPictures(admin.page, [await picture(admin.page)])
    await sendPictures(member.page, [
      await picture(member.page),
      await picture(member.page),
      await picture(member.page),
    ])

    await openImages(member.page)
    const cells = member.page.getByTestId('image')
    await expect(cells).toHaveCount(4)
    await expect(cells.getByTestId('thumbnail')).toHaveCount(4)
    expect(await horizontalOverflow(member.page)).toBe(0)
    await cells.last().click()
    await expect(member.page.getByTestId('viewer')).toHaveAttribute('data-full', 'true')
    await member.page.keyboard.press('Escape')
    await expect(member.page.getByTestId('viewer')).toHaveCount(0)

    await member.page.getByTestId('select-images').click()
    await expect(cells.last()).toBeDisabled()
    await expect(member.page.getByTestId('delete-images')).toBeDisabled()
    await cells.nth(0).click()
    await cells.nth(1).click()
    await cells.nth(2).click()
    await cells.nth(1).click()
    await expect(member.page.getByTestId('selection-size')).toHaveText('Selected: 2 (0.1 MB)')
    expect(await horizontalOverflow(member.page)).toBe(0)
    await member.page.getByTestId('delete-images').click()
    await expect(member.page.getByTestId('selection')).toContainText('Delete the selected images (2)? They disappear from the room for everyone and cannot be restored.')
    await member.page.getByTestId('delete-images-yes').click()
    await expect(cells).toHaveCount(2)
    await expect(member.page.getByTestId('images')).toHaveAttribute('data-phase', 'browse')
    await expect(images(admin.page)).toHaveCount(2)
    await expect(admin.page.getByTestId('message-text')).toHaveText(['This message was unsent.', 'This message was unsent.'])

    await openImages(admin.page)
    const all = admin.page.getByTestId('image')
    await expect(all).toHaveCount(2)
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
    await admin.page.getByTestId('select-images').click()
    await all.nth(0).click()
    await all.nth(1).click()
    await admin.page.getByTestId('delete-images').click()
    await admin.page.getByTestId('delete-images-yes').click()
    await expect(admin.page.getByTestId('selection')).toContainText('Confirm with your passkey to delete images that someone else sent.')
    admin.authenticator.failNext('NotAllowedError', 'get')
    await admin.page.getByTestId('delete-images-passkey').click()
    await expect(admin.page.getByTestId('notice')).toHaveText('The passkey was not used. Try again.')
    await expect(cells).toHaveCount(2)
    await admin.page.getByTestId('delete-images-passkey').click()
    await expect(admin.page.getByTestId('images-empty')).toBeVisible()
    await expect(member.page.getByTestId('images-empty')).toBeVisible()
    await member.page.getByTestId('images-back').click()
    await expect(images(member.page)).toHaveCount(0)
    await expect(member.page.getByTestId('message-text')).toHaveText([
      'This message was unsent.',
      'This message was unsent.',
      'An admin deleted this message.',
      'This message was unsent.',
    ])
  })

  test('older images follow on request, and new ones appear while it is open', async ({ device }) => {
    test.slow()
    const { admin, member } = await roomOfTwo(device, 'Archive')
    const file = await picture(member.page, { width: 40, height: 40 })
    await sendPictures(member.page, Array.from({ length: 62 }, (_, index) => ({ ...file, name: `${index}.png` })))
    await openImages(admin.page)
    const cells = admin.page.getByTestId('image')
    await expect(cells).toHaveCount(60)
    await expect(cells.first().getByTestId('thumbnail')).toBeVisible()
    await admin.page.getByTestId('more-images').click()
    await expect(cells).toHaveCount(62)
    await expect(admin.page.getByTestId('more-images')).toHaveCount(0)
    await cells.last().scrollIntoViewIfNeeded()
    await expect(cells.last().getByTestId('thumbnail')).toBeVisible()

    await sendPictures(member.page, [file])
    await expect(cells).toHaveCount(63)
    await expect(admin.page.getByTestId('more-images')).toHaveCount(0)
  })
})

test.describe('storage', () => {
  test('an admin sees how much is used, and is warned when it runs out', async ({ device }) => {
    const { admin } = await roomOfTwo(device, 'Space')
    await sendPictures(admin.page, [
      await picture(admin.page, { width: 1200, height: 1200, noise: true }),
    ])
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('storage-use')).toHaveText(/^0\.\d MB of 50 MB used$/)
    await expect(admin.page.getByTestId('storage-warning')).toHaveCount(0)
    await backToChat(admin.page)

    await admin.page.route('**/api/room/admin', async (route) => {
      const response = await route.fetch()
      const state = await response.json() as Record<string, unknown>
      await route.fulfill({
        response,
        json: {
          ...state,
          storage: { used: 41_000_000, capacity: 50_000_000 },
        },
      })
    })
    await openAdmin(admin.page)
    await expect(admin.page.getByTestId('storage-use')).toHaveText('41 MB of 50 MB used')
    await expect(admin.page.getByTestId('storage-warning')).toContainText('The storage is almost full.')
    expect(await horizontalOverflow(admin.page)).toBe(0)
    await admin.page.getByTestId('admin-images').click()
    await expect(admin.page.getByTestId('image')).toHaveCount(1)
  })

  test('text and reactions that the room does not take are not lost silently', async ({ device }) => {
    const { admin, member } = await roomOfTwo(device, 'Brimful')
    const { page } = member
    let reason: RejectReason | undefined
    await page.routeWebSocket(/\/api\/room\/socket/, (route) => {
      const server = route.connectToServer()
      route.onMessage((data) => {
        const text = String(data)
        const frame = text.startsWith('{')
          ? JSON.parse(text) as { t: string, id?: string }
          : undefined
        if (reason && (frame?.t === 'send' || frame?.t === 'react'))
          route.send(JSON.stringify({ t: 'rejected', id: frame.id, reason }))
        else
          server.send(data)
      })
    })
    await page.reload()
    await sendMessage(admin.page, 'How are you?')
    await expect(page.getByTestId('message-text')).toHaveText(['How are you?'])

    reason = 'storage_full'
    await page.getByTestId('message-menu').click()
    await page.getByTestId('react').first().click()
    await expect(page.getByTestId('chat-notice')).toContainText('This room\'s storage is full.')
    expect(await horizontalOverflow(page)).toBe(0)
    await page.getByTestId('message-input').fill('Fine')
    await page.getByTestId('send').click()
    await expect(page.getByTestId('chat-notice')).toHaveCount(0)
    await expect(page.getByTestId('message-problem')).toContainText('This room\'s storage is full.')

    reason = 'unavailable'
    await page.getByTestId('message-menu').click()
    await page.getByTestId('react').first().click()
    await expect(page.getByTestId('chat-notice')).toHaveText('Something went wrong. Try again.')
    await page.getByTestId('retry').click()
    await expect(page.getByTestId('message-problem')).toContainText('This message was not sent.')

    reason = undefined
    await page.getByTestId('retry').click()
    await expect(page.getByTestId('message').last()).toHaveAttribute('data-state', 'sent')
    await expect(admin.page.getByTestId('message-text')).toHaveText(['How are you?', 'Fine'])
  })
})

test.describe('Japanese', () => {
  test('images are shown in Japanese', async ({ device }) => {
    const { page } = await device({ locale: 'ja-JP' })
    await createRoom(page, '写真')
    await page.getByTestId('create-passkey').click()
    await expect(page.getByTestId('choose-images')).toHaveAccessibleName('画像を送る')
    await expect(page.getByTestId('open-images')).toHaveAccessibleName('画像')
    await sendPictures(page, [await picture(page)])
    await expect(images(page)).toHaveAccessibleName(/^\d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2} に送信された画像$/)

    await page.route('**/api/room/images', route => route.request().method() === 'POST'
      ? route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'storage_full' }),
        })
      : route.continue())
    await page.getByTestId('image-input').setInputFiles(await picture(page))
    await expect(page.getByTestId('message-problem')).toContainText('容量がいっぱいのため送れませんでした。')
    await expect(page.getByTestId('retry')).toHaveText('もう一度送る')
    expect(await horizontalOverflow(page)).toBe(0)

    await openImages(page)
    await expect(page.getByRole('heading')).toHaveText('画像')
    await page.getByTestId('select-images').click()
    await page.getByTestId('image').click()
    await expect(page.getByTestId('selection-size')).toHaveText('1 枚を選択中(0.1 MB)')
    await page.getByTestId('delete-images').click()
    await expect(page.getByTestId('selection')).toContainText('選んだ 1 枚の画像を削除しますか? 全員の Room から消え、元に戻せません。')
    expect(await horizontalOverflow(page)).toBe(0)
    await page.getByTestId('cancel-selection').click()
    await page.getByTestId('images-back').click()
    await openAdmin(page)
    await expect(page.getByTestId('storage')).toContainText('50 MB のうち 0.1 MB を使用')
    expect(await horizontalOverflow(page)).toBe(0)
  })
})
