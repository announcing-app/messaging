import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { openDisplayName, openIcon, sealDisplayName, sealIcon } from '../../src/client/crypto/profile.ts'
import { unsealText } from '../../src/client/crypto/sealed.ts'
import { ICON_SIZE, SEALED_ICON_PATTERN, SEALED_NAME_PATTERN } from '../../src/shared/api.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const binding = { roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw' }
const other = { roomId: 'k7m2p9xq', userId: 'BAECAwQFBgcICQoLDA0ODw' }

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

function decrypt(sealed: string, purpose: string): Buffer {
  const data = Buffer.from(sealed, 'base64url')
  expect(data[0]).toBe(1)
  const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), `messaging/v1/data-key|${purpose}|${binding.userId}`, 32))
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
  decipher.setAAD(Buffer.from(`messaging/v1/data|1|${purpose}|k7m2p9xq|${binding.userId}`))
  decipher.setAuthTag(data.subarray(data.length - 16))
  return Buffer.concat([
    decipher.update(data.subarray(13, data.length - 16)),
    decipher.final(),
  ])
}

describe('a display name', () => {
  it('opens for the same room key, room and member, and always has the same size', async () => {
    const key = await master()
    for (const name of [
      'Hana',
      '\u5C71\u7530 \u82B1\u5B50',
      '\u{1F600}'.repeat(40),
    ]) {
      const sealed = await sealDisplayName(key, binding, name)
      expect(sealed).toMatch(SEALED_NAME_PATTERN)
      expect(await openDisplayName(key, binding, sealed)).toBe(name)
    }
  })

  it('does not open for another member, another room, another key, or as a username', async () => {
    const key = await master()
    const sealed = await sealDisplayName(key, binding, 'Hana')
    await expect(openDisplayName(key, other, sealed)).rejects.toThrow()
    await expect(openDisplayName(key, { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openDisplayName(await master(Uint8Array.from(raw, byte => byte ^ 1)), binding, sealed)).rejects.toThrow()
    await expect(unsealText(key, { purpose: 'username', roomId: binding.roomId, id: binding.userId }, sealed)).rejects.toThrow()
  })

  it('uses a key for this member, in the documented layout', async () => {
    const plain = decrypt(await sealDisplayName(await master(), binding, 'Hana'), 'display-name')
    expect(plain).toEqual(Buffer.concat([
      Buffer.from('Hana'),
      Buffer.from([0x80]),
      Buffer.alloc(156),
    ]))
  })
})

describe('an icon', () => {
  const image = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7) % 256)

  it('opens for the same room key, room and member, and always has the same size', async () => {
    const key = await master()
    for (const length of [1, 500, ICON_SIZE - 1]) {
      const sealed = await sealIcon(key, binding, image(length))
      expect(sealed).toMatch(SEALED_ICON_PATTERN)
      expect(await openIcon(key, binding, sealed)).toEqual(image(length))
    }
    const zeros = Uint8Array.from([255, 216, 0, 0, 0])
    expect(await openIcon(key, binding, await sealIcon(key, binding, zeros))).toEqual(zeros)
  })

  it('refuses an image that is empty or does not fit', async () => {
    const key = await master()
    await expect(sealIcon(key, binding, image(0))).rejects.toThrow(RangeError)
    await expect(sealIcon(key, binding, image(ICON_SIZE))).rejects.toThrow(RangeError)
  })

  it('does not open for another member, another room or another key', async () => {
    const key = await master()
    const sealed = await sealIcon(key, binding, image(300))
    await expect(openIcon(key, other, sealed)).rejects.toThrow()
    await expect(openIcon(key, { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openIcon(await master(Uint8Array.from(raw, byte => byte ^ 1)), binding, sealed)).rejects.toThrow()
  })

  it('uses a key for this member, in the documented layout', async () => {
    const plain = decrypt(await sealIcon(await master(), binding, image(300)), 'icon')
    expect(plain).toEqual(Buffer.concat([
      Buffer.from(image(300)),
      Buffer.from([0x80]),
      Buffer.alloc(ICON_SIZE - 301),
    ]))
  })
})
