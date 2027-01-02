import type { Device } from './support/fixtures.ts'
import { expect, test } from './support/fixtures.ts'
import { backToChat, inviteMember, join, openRoomWithPassphrase, sendMessage } from './support/flows.ts'
import { picture } from './support/pictures.ts'

const PASSPHRASE = 'correct horse battery'

async function roomWithMallory(device: () => Promise<Device>, name: string) {
  const admin = await device()
  const room = await openRoomWithPassphrase(admin, name, PASSPHRASE)
  const link = await inviteMember(admin.page, 'Mallory')
  await backToChat(admin.page)
  const mallory = await device()
  await join(mallory, link, PASSPHRASE)
  return { admin, mallory, room }
}

function segment(marker: number, ...content: number[]): number[] {
  const length = content.length + 2
  return [
    0xFF,
    marker,
    length >> 8,
    length & 0xFF,
    ...content,
  ]
}

function frame(side: number): number[] {
  const size = [side >> 8, side & 0xFF]
  return segment(0xC2, 8, ...size, ...size, 1, 1, 0x11, 0)
}

function disguised(side: number): number[] {
  const table = (kind: number) => segment(0xC4, kind, 1, ...Array.from<number>({ length: 15 }).fill(0), 0)
  return [
    0xFF,
    0xD8,
    0xFF,
    0x00,
    0,
    6,
    ...segment(0xFE, ...frame(16)),
    ...segment(0xDB, 0, ...Array.from<number>({ length: 64 }).fill(1)),
    ...frame(side),
    ...table(0x00),
    ...table(0x10),
    ...segment(0xDA, 1, 1, 0, 0, 0, 0),
    0xFF,
    0xD9,
  ]
}

async function encodeAs(device: Device, bytes: number[]): Promise<void> {
  await device.page.evaluate((bytes) => {
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      callback(new Blob([
        Uint8Array.from(bytes),
      ], { type: 'image/jpeg' }))
    }
  }, bytes)
}

test.describe('a member with changed software', () => {
  test('cannot stop the conversation with an impossible time', async ({ device }) => {
    const { admin, mallory } = await roomWithMallory(device, 'Clockwork')
    await sendMessage(admin.page, 'Good morning')
    await mallory.page.evaluate(() => {
      Date.now = () => 9e15
    })
    await mallory.page.getByTestId('message-input').fill('tick')
    await mallory.page.getByTestId('send').click()
    const texts = admin.page.getByTestId('message-text')
    await expect(texts).toHaveText(['Good morning', 'This message cannot be read.'])
    await sendMessage(admin.page, 'Still here')
    await admin.page.reload()
    await expect(texts).toHaveText(['Good morning', 'This message cannot be read.', 'Still here'])
  })

  test('cannot send an image, or use a picture, that is larger than it says', async ({ device }) => {
    const { admin, mallory, room } = await roomWithMallory(device, 'Large')
    const honest = await picture(mallory.page)
    await encodeAs(mallory, disguised(4000))
    await mallory.page.getByTestId('image-input').setInputFiles(honest)
    await expect(mallory.page.getByTestId('message')).toHaveAttribute('data-state', 'sent')
    await mallory.page.getByTestId('open-settings').click()
    await expect(mallory.page.getByTestId('choose-picture')).toBeEnabled()
    await mallory.page.getByTestId('picture-input').setInputFiles(honest)
    await expect(mallory.page.getByTestId('profile-saved')).toBeVisible()

    await admin.page.goto('about:blank')
    const loaded: string[] = []
    admin.page.on('response', (response) => {
      const [, kind] = /\/(thumbnail|icons)\b/.exec(response.url()) ?? []
      if (kind && response.ok())
        loaded.push(kind)
    })
    await admin.page.goto(room.url)
    await expect.poll(() => loaded.toSorted()).toEqual(['icons', 'thumbnail'])
    await expect(admin.page.getByTestId('message-image')).toBeVisible()
    await admin.page.getByTestId('message-image').click()
    await expect(admin.page.getByTestId('viewer-failed')).toHaveText('This image could not be loaded.')
    await admin.page.getByTestId('viewer-close').click()
    await expect(admin.page.getByTestId('thumbnail')).toHaveCount(0)
    await expect(admin.page.getByTestId('message').getByTestId('avatar')).toHaveText('M')
    await sendMessage(admin.page, 'Still here')
  })
})
