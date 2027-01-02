import type { BrowserContext, Locator, Page } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { expect } from '@playwright/test'

export interface PictureFile {
  name: string
  mimeType: string
  buffer: Buffer
}

export async function picture(page: Page, input: { width?: number, height?: number, type?: 'image/png' | 'image/jpeg', noise?: boolean } = {}): Promise<PictureFile> {
  const { width = 400, height = 200, type = 'image/png', noise = false } = input
  const encoded = await page.evaluate(({ width, height, type, noise }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = '#ff0000'
    context.fillRect(0, 0, width / 2, height)
    context.fillStyle = '#0000ff'
    context.fillRect(width / 2, 0, width / 2, height)
    if (noise) {
      const data = context.getImageData(0, 0, width, height)
      for (let i = 0; i < data.data.length; i++) {
        if (i % 4 !== 3)
          data.data[i] = Math.floor(Math.random() * 256)
      }
      context.putImageData(data, 0, 0)
    }
    return canvas.toDataURL(type, 0.95).split(',')[1]!
  }, {
    width,
    height,
    type,
    noise,
  })
  return {
    name: 'picture',
    mimeType: type,
    buffer: Buffer.from(encoded, 'base64'),
  }
}

export function withExif(jpeg: Buffer, description: string, orientation: number): Buffer {
  const text = Buffer.from(`${description}\0`, 'latin1')
  const directory = Buffer.alloc(2 + 2 * 12 + 4)
  directory.writeUInt16LE(2, 0)
  directory.writeUInt16LE(0x010E, 2)
  directory.writeUInt16LE(2, 4)
  directory.writeUInt32LE(text.length, 6)
  directory.writeUInt32LE(8 + directory.length, 10)
  directory.writeUInt16LE(0x0112, 14)
  directory.writeUInt16LE(3, 16)
  directory.writeUInt32LE(1, 18)
  directory.writeUInt16LE(orientation, 22)
  const body = Buffer.concat([
    Buffer.from('Exif\0\0II*\0\x08\0\0\0', 'latin1'),
    directory,
    text,
  ])
  const head = Buffer.from([0xFF, 0xE1, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([
    jpeg.subarray(0, 2),
    head,
    body,
    jpeg.subarray(2),
  ])
}

export async function look(image: Locator, points: [number, number][]) {
  return await image.evaluate(async (element: HTMLImageElement, points) => {
    await element.decode()
    const canvas = document.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(element, 0, 0)
    return {
      width: canvas.width,
      height: canvas.height,
      colors: points.map(([x, y]) => {
        const [red = 0, , blue = 0] = context.getImageData(x * (canvas.width - 1), y * (canvas.height - 1), 1, 1).data
        return red > 200 && blue < 60
          ? 'red'
          : blue > 200 && red < 60
            ? 'blue'
            : 'other'
      }),
    }
  }, points)
}

export async function keepFiles(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const files = new Map<string, Blob>()
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (file: Blob) => {
      const url = create(file)
      files.set(url, file)
      return url
    }
    Object.assign(window, { __files: files })
  })
}

export async function fileOf(image: Locator): Promise<{ type: string, bytes: Buffer }> {
  const { type, encoded } = await image.evaluate(async (element: HTMLImageElement) => {
    const { __files: files } = window as unknown as { __files: Map<string, Blob> }
    const blob = files.get(element.src)!
    let binary = ''
    for (const byte of new Uint8Array(await blob.arrayBuffer()))
      binary += String.fromCharCode(byte)
    return {
      type: blob.type,
      encoded: btoa(binary),
    }
  })
  return {
    type,
    bytes: Buffer.from(encoded, 'base64'),
  }
}

export async function sendPictures(page: Page, files: PictureFile[]): Promise<void> {
  const images = page.getByTestId('message-image')
  const before = await images.count()
  await page.getByTestId('image-input').setInputFiles(files)
  await expect(images).toHaveCount(before + files.length)
  await expect(page.locator('[data-testid="message"][data-state="sending"]')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByTestId('message-problem')).toHaveCount(0)
}
