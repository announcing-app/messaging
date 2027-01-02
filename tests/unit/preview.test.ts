import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { openMessage, sealMessage } from '../../src/client/crypto/message.ts'
import { openPreview, previewOf, sealPreview } from '../../src/client/crypto/preview.ts'
import { pad, seal } from '../../src/client/crypto/sealed.ts'
import { SEALED_PREVIEW_PATTERN } from '../../src/shared/push.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const binding = { roomId: 'k7m2p9xq', sender: 'AAECAwQFBgcICQoLDA0ODw', id: 'EBESExQVFhcYGRobHB0eHw' }
const at = 1_800_000_000_000
const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

describe('the preview of a message', () => {
  it('is one line of at most 100 characters, cut between characters', () => {
    expect(previewOf('hello')).toBe('hello')
    expect(previewOf('one\n\n  two\tthree ')).toBe('one two three')
    expect(previewOf('from\u0002 a\u0000PDF\u007F')).toBe('from a PDF')
    expect(previewOf('a'.repeat(100))).toBe('a'.repeat(100))
    expect(previewOf('a'.repeat(101))).toBe(`${'a'.repeat(99)}\u2026`)
    expect(previewOf('\u{1F600}'.repeat(101))).toBe(`${'\u{1F600}'.repeat(99)}\u2026`)
    expect(previewOf(family.repeat(20))).toBe(`${family.repeat(14)}\u2026`)
    expect(previewOf(`${'a'.repeat(98)} ${'b'.repeat(20)}`)).toBe(`${'a'.repeat(98)}\u2026`)
  })

  it('opens for the same room key, room, sender and message, and always has the same size', async () => {
    const key = await master()
    for (const text of [
      'ok',
      '\u3072\u307F\u3064'.repeat(30),
      '\u{1F600}'.repeat(5000),
    ]) {
      const sealed = await sealPreview(key, binding, { text, at })
      expect(sealed).toMatch(SEALED_PREVIEW_PATTERN)
      expect(await openPreview(key, binding, sealed)).toEqual({
        text: previewOf(text),
        at,
      })
    }
  })

  it('is refused when it is longer than a preview, more than one line, or from no time at all', async () => {
    const key = await master()
    const context = { purpose: 'preview', roomId: binding.roomId, id: `${binding.sender}.${binding.id}` } as const
    const sealed = async (text: string, time: bigint, size = 401) => {
      const bytes = new Uint8Array(8 + size)
      new DataView(bytes.buffer).setBigUint64(0, time)
      bytes.set(pad(new TextEncoder().encode(text), size), 8)
      return await seal(key, context, bytes)
    }
    for (const text of [
      'a'.repeat(101),
      'one\ntwo',
      'one\u2028two',
      'bell\u0007',
    ])
      await expect(openPreview(key, binding, await sealed(text, 1n)), JSON.stringify(text)).rejects.toThrow(/Malformed/)
    for (const time of [0n, 8_640_000_000_000_001n, 2n ** 64n - 1n])
      await expect(openPreview(key, binding, await sealed('hello', time)), String(time)).rejects.toThrow(/Malformed/)
    await expect(openPreview(key, binding, await sealed('hello', 1n, 402))).rejects.toThrow(/Malformed/)
    expect(await openPreview(key, binding, await sealed('', 1n))).toEqual({ text: '', at: 1 })
  })

  it('does not open when anything differs, or in place of the message', async () => {
    const key = await master()
    const sealed = await sealPreview(key, binding, { text: 'hello', at })
    await expect(openPreview(key, { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openPreview(key, { ...binding, sender: 'BAECAwQFBgcICQoLDA0ODw' }, sealed)).rejects.toThrow()
    await expect(openPreview(key, { ...binding, id: 'FBESExQVFhcYGRobHB0eHw' }, sealed)).rejects.toThrow()
    await expect(openPreview(await master(Uint8Array.from(raw, byte => byte ^ 1)), binding, sealed)).rejects.toThrow()
    await expect(openMessage(key, binding, sealed)).rejects.toThrow()
    await expect(openPreview(key, binding, await sealMessage(key, binding, { text: 'hello', at: 1 }))).rejects.toThrow()
  })

  it('uses a key for this sender and message, in the documented layout', async () => {
    const data = Buffer.from(await sealPreview(await master(), binding, { text: 'hello', at }), 'base64url')
    expect(data).toHaveLength(438)
    expect(data[0]).toBe(1)
    const id = 'AAECAwQFBgcICQoLDA0ODw.EBESExQVFhcYGRobHB0eHw'
    const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), `messaging/v1/data-key|preview|${id}`, 32))
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
    decipher.setAAD(Buffer.from(`messaging/v1/data|1|preview|k7m2p9xq|${id}`))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(13, data.length - 16)),
      decipher.final(),
    ])
    expect(plain).toEqual(Buffer.concat([
      Buffer.from('000001a3185c5000', 'hex'),
      Buffer.from('hello'),
      Buffer.from([0x80]),
      Buffer.alloc(395),
    ]))
  })
})
