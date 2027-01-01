import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { isReaction, openReaction, sealReaction } from '../../src/client/crypto/reaction.ts'
import { seal } from '../../src/client/crypto/sealed.ts'
import { utf8 } from '../../src/shared/base64url.ts'
import { SEALED_REACTION_PATTERN } from '../../src/shared/chat.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const binding = { roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw', messageId: 'EBESExQVFhcYGRobHB0eHw' }
const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

describe('a reaction', () => {
  it('is exactly one emoji', () => {
    for (const emoji of [
      '\u{1F44D}',
      '\u2764\uFE0F',
      '\u{1F44D}\u{1F3FD}',
      family,
      '\u{1F1EF}\u{1F1F5}',
    ])
      expect(isReaction(emoji), emoji).toBe(true)
    for (const text of [
      '',
      'a',
      'ok',
      '\u{1F44D}\u{1F44D}',
      '\u{1F44D} ',
      'x\u{1F44D}',
      '1',
      '\u{1F44D}'.concat('\u200D\u{1F44D}'.repeat(12)),
    ])
      expect(isReaction(text), text).toBe(false)
  })

  it('opens for the same room key, room, member and message, and always has the same size', async () => {
    const key = await master()
    for (const emoji of ['\u{1F44D}', '\u2764\uFE0F', family]) {
      const sealed = await sealReaction(key, binding, emoji)
      expect(sealed).toMatch(SEALED_REACTION_PATTERN)
      expect(await openReaction(key, binding, sealed)).toBe(emoji)
    }
    expect(await sealReaction(key, binding, '\u{1F44D}')).not.toBe(await sealReaction(key, binding, '\u{1F44D}'))
    await expect(sealReaction(key, binding, 'nice')).rejects.toThrow(RangeError)
  })

  it('does not open when the room, the member or the message differs, or when it is not an emoji', async () => {
    const key = await master()
    const sealed = await sealReaction(key, binding, '\u{1F44D}')
    await expect(openReaction(key, { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openReaction(key, { ...binding, userId: 'BAECAwQFBgcICQoLDA0ODw' }, sealed)).rejects.toThrow()
    await expect(openReaction(key, { ...binding, messageId: 'FBESExQVFhcYGRobHB0eHw' }, sealed)).rejects.toThrow()
    await expect(openReaction(await master(Uint8Array.from(raw, byte => byte ^ 1)), binding, sealed)).rejects.toThrow()

    const context = { purpose: 'reaction', roomId: binding.roomId, id: `${binding.userId}.${binding.messageId}` } as const
    const padded = (text: string, size = 64) => {
      const bytes = new Uint8Array(size)
      bytes.set(utf8(text))
      bytes[utf8(text).length] = 0x80
      return bytes
    }
    await expect(openReaction(key, binding, await seal(key, context, padded('hello')))).rejects.toThrow(/Malformed/)
    await expect(openReaction(key, binding, await seal(key, context, padded('\u{1F44D}', 128)))).rejects.toThrow(/Malformed/)
  })

  it('uses a key for this member and message, in the documented layout', async () => {
    const sealed = await sealReaction(await master(), binding, '\u{1F44D}')
    const data = Buffer.from(sealed, 'base64url')
    expect(data).toHaveLength(93)
    expect(data[0]).toBe(1)
    const id = 'AAECAwQFBgcICQoLDA0ODw.EBESExQVFhcYGRobHB0eHw'
    const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), `messaging/v1/data-key|reaction|${id}`, 32))
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
    decipher.setAAD(Buffer.from(`messaging/v1/data|1|reaction|k7m2p9xq|${id}`))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(13, data.length - 16)),
      decipher.final(),
    ])
    expect(plain).toEqual(Buffer.concat([
      Buffer.from('\u{1F44D}'),
      Buffer.from([0x80]),
      Buffer.alloc(59),
    ]))
  })
})
