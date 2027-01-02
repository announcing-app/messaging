import type { Encode } from '../../src/client/lib/images.ts'
import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { openImage, openImageInfo, sealImage, sealImageInfo } from '../../src/client/crypto/image.ts'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { openMessage, sealContent, sealMessage } from '../../src/client/crypto/message.ts'
import { encodeWithin, fitWithin } from '../../src/client/lib/images.ts'
import { SEALED_MESSAGE_PATTERN } from '../../src/shared/chat.ts'
import { SEALED_OVERHEAD } from '../../src/shared/images.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const binding = { roomId: 'k7m2p9xq', sender: 'AAECAwQFBgcICQoLDA0ODw', id: 'EBESExQVFhcYGRobHB0eHw' }
const id = `${binding.sender}.${binding.id}`
const picture = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256)

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

function decrypt(data: Buffer, purpose: string): Buffer {
  expect(data[0]).toBe(1)
  const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), `messaging/v1/data-key|${purpose}|${id}`, 32))
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
  decipher.setAAD(Buffer.from(`messaging/v1/data|1|${purpose}|k7m2p9xq|${id}`))
  decipher.setAuthTag(data.subarray(data.length - 16))
  return Buffer.concat([
    decipher.update(data.subarray(13, data.length - 16)),
    decipher.final(),
  ])
}

describe('a sealed image', () => {
  it('opens for the same room key, room, sender and message, as the same part', async () => {
    const key = await master()
    for (const purpose of ['image', 'thumbnail'] as const) {
      const sealed = await sealImage(key, purpose, binding, picture)
      expect(sealed).toHaveLength(picture.length + SEALED_OVERHEAD)
      expect(await openImage(key, purpose, binding, sealed)).toEqual(picture)
    }
  })

  it('does not open anywhere else, or after it was altered', async () => {
    const key = await master()
    const sealed = await sealImage(key, 'image', binding, picture)
    await expect(openImage(key, 'thumbnail', binding, sealed)).rejects.toThrow()
    await expect(openImage(key, 'image', { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openImage(key, 'image', { ...binding, sender: 'BAECAwQFBgcICQoLDA0ODw' }, sealed)).rejects.toThrow()
    await expect(openImage(key, 'image', { ...binding, id: 'FBESExQVFhcYGRobHB0eHw' }, sealed)).rejects.toThrow()
    await expect(openImage(await master(Uint8Array.from(raw, byte => byte ^ 1)), 'image', binding, sealed)).rejects.toThrow()
    sealed[100]! ^= 1
    await expect(openImage(key, 'image', binding, sealed)).rejects.toThrow()
  })

  it('uses a key for this one image, in the documented layout', async () => {
    const key = await master()
    for (const purpose of ['image', 'thumbnail'] as const)
      expect(decrypt(Buffer.from(await sealImage(key, purpose, binding, picture)), purpose)).toEqual(Buffer.from(picture))
  })
})

describe('what is known about an image', () => {
  const info = { width: 2048, height: 1536, type: 'image/webp' } as const
  const at = 1798848000000

  it('is sealed like a message, and always has the same length', async () => {
    const key = await master()
    for (const image of [
      info,
      { width: 1, height: 1, type: 'image/jpeg' } as const,
    ]) {
      const sealed = await sealImageInfo(key, binding, { image, at })
      expect(sealed).toMatch(SEALED_MESSAGE_PATTERN)
      expect(sealed).toHaveLength(210)
      expect(await openImageInfo(key, binding, sealed)).toEqual({ image, at })
    }
  })

  it('is not taken for text, and text is not taken for it', async () => {
    const key = await master()
    await expect(openMessage(key, binding, await sealImageInfo(key, binding, { image: info, at }))).rejects.toThrow(/Malformed/)
    await expect(openImageInfo(key, binding, await sealMessage(key, binding, { text: 'hello', at }))).rejects.toThrow(/Malformed/)
  })

  it('names one of the two types an image can have, and a plausible size', async () => {
    const key = await master()
    for (const image of [
      null,
      'image',
      {},
      { ...info, type: 'image/svg+xml' },
      { ...info, type: 'text/html' },
      { ...info, width: 0 },
      { ...info, width: 1.5 },
      { ...info, height: '5' },
      { ...info, height: 10_001 },
    ])
      await expect(openImageInfo(key, binding, await sealContent(key, binding, { image, at } as { at: number })), JSON.stringify(image)).rejects.toThrow(/Malformed/)
    const later = await sealContent(key, binding, {
      image: { ...info, later: 1 },
      at,
      later: 2,
    } as { at: number })
    expect(await openImageInfo(key, binding, later)).toEqual({ image: info, at })
  })

  it('uses the documented layout', async () => {
    const json = '{"image":{"width":2048,"height":1536,"type":"image/webp"},"at":1798848000000}'
    const sealed = Buffer.from(await sealImageInfo(await master(), binding, { image: info, at }), 'base64url')
    expect(decrypt(sealed, 'message')).toEqual(Buffer.concat([
      Buffer.from(json),
      Buffer.from([0x80]),
      Buffer.alloc(128 - json.length - 1),
    ]))
  })
})

describe('reducing an image', () => {
  it('keeps the proportions, and never enlarges', () => {
    expect(fitWithin({ width: 4000, height: 3000 }, 2048)).toEqual({ width: 2048, height: 1536 })
    expect(fitWithin({ width: 3000, height: 4000 }, 2048)).toEqual({ width: 1536, height: 2048 })
    expect(fitWithin({ width: 800, height: 600 }, 2048)).toEqual({ width: 800, height: 600 })
    expect(fitWithin({ width: 10_000, height: 1 }, 2048)).toEqual({ width: 2048, height: 1 })
  })

  it('lowers the quality first and the size next, until it fits', async () => {
    const tried: [number, number][] = []
    const encode: Encode = async ({ width, height }, quality) => {
      tried.push([width, quality])
      return new Blob([
        new Uint8Array(Math.round(width * height * quality)),
      ])
    }
    const source = { width: 2000, height: 1000 }
    expect((await encodeWithin(source, 1000, 500_000, encode)).size).toEqual({ width: 1000, height: 500 })
    expect(tried).toEqual([
      [1000, 0.85],
    ])

    tried.length = 0
    const reduced = await encodeWithin(source, 1000, 200_000, encode)
    expect(tried).toEqual([
      [1000, 0.85],
      [1000, 0.75],
      [1000, 0.6],
      [750, 0.85],
      [750, 0.75],
      [750, 0.6],
    ])
    expect(reduced.size).toEqual({ width: 750, height: 375 })
    expect(reduced.blob.size).toBeLessThanOrEqual(200_000)
    await expect(encodeWithin(source, 1000, 10, encode)).rejects.toThrow(RangeError)
  })
})
