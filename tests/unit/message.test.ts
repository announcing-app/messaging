import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { normalizeMessageText, openMessage, sealContent, sealMessage } from '../../src/client/crypto/message.ts'
import { seal } from '../../src/client/crypto/sealed.ts'
import { fromBase64Url, toBase64Url, utf8 } from '../../src/shared/base64url.ts'
import { SEALED_MESSAGE_PATTERN } from '../../src/shared/chat.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const binding = { roomId: 'k7m2p9xq', sender: 'AAECAwQFBgcICQoLDA0ODw', id: 'EBESExQVFhcYGRobHB0eHw' }
const at = 1798848000000

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

describe('message text', () => {
  it('is trimmed, uses one kind of line break, and has 1 to 5000 characters', () => {
    expect(normalizeMessageText('  hello\r\nworld\r!  ')).toBe('hello\nworld\n!')
    expect(normalizeMessageText('か\u3099')).toBe('が')
    expect(normalizeMessageText('   \n ')).toBeUndefined()
    expect(normalizeMessageText('x'.repeat(5000))).toHaveLength(5000)
    expect(normalizeMessageText('x'.repeat(5001))).toBeUndefined()
    expect(normalizeMessageText('\u{1F600}'.repeat(5000))).toHaveLength(10000)
    expect(normalizeMessageText('\u{1F600}'.repeat(5001))).toBeUndefined()
  })
})

describe('sealed messages', () => {
  it('open for the same room key, room, sender and message', async () => {
    const key = await master()
    const sealed = await sealMessage(key, binding, { text: 'こんにちは\n"quoted" \u{1F600}', at })
    expect(sealed).toMatch(SEALED_MESSAGE_PATTERN)
    expect(await openMessage(key, binding, sealed)).toEqual({ text: 'こんにちは\n"quoted" \u{1F600}', at })
    expect(await sealMessage(key, binding, { text: 'こんにちは', at })).not.toBe(await sealMessage(key, binding, { text: 'こんにちは', at }))
  })

  it('do not open when the room, the sender or the identifier differs, or the data was altered', async () => {
    const key = await master()
    const sealed = await sealMessage(key, binding, { text: 'hello', at })
    await expect(openMessage(key, { ...binding, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(openMessage(key, { ...binding, sender: 'BAECAwQFBgcICQoLDA0ODw' }, sealed)).rejects.toThrow()
    await expect(openMessage(key, { ...binding, id: 'FBESExQVFhcYGRobHB0eHw' }, sealed)).rejects.toThrow()
    await expect(openMessage(await master(Uint8Array.from(raw, byte => byte ^ 1)), binding, sealed)).rejects.toThrow()
    const bytes = fromBase64Url(sealed)
    bytes[20]! ^= 1
    await expect(openMessage(key, binding, toBase64Url(bytes))).rejects.toThrow()
  })

  it('hide the exact length, and fit the longest message into what the server accepts', async () => {
    const key = await master()
    const lengths = new Set<number>()
    for (const text of [
      'y',
      'yes',
      'no',
      'x'.repeat(23),
    ])
      lengths.add((await sealMessage(key, binding, { text, at })).length)
    expect([...lengths]).toEqual([124])
    expect((await sealMessage(key, binding, {
      text: 'x'.repeat(60),
      at,
    })).length).toBe(210)

    for (const text of [
      '\u{1F600}'.repeat(5000),
      '\u0001'.repeat(5000),
      '"'.repeat(5000),
    ]) {
      const sealed = await sealMessage(key, binding, { text, at })
      expect(sealed).toMatch(SEALED_MESSAGE_PATTERN)
      expect((await openMessage(key, binding, sealed)).text).toBe(text)
    }
  })

  it('refuse content that is not a message', async () => {
    const key = await master()
    const context = { purpose: 'message', roomId: binding.roomId, id: `${binding.sender}.${binding.id}` } as const
    const padded = (text: string) => {
      const bytes = new Uint8Array(64)
      bytes.set(utf8(text))
      bytes[utf8(text).length] = 0x80
      return bytes
    }
    for (const content of [
      '{"text":7,"at":1}',
      '{"text":"x"}',
      '{"text":"x","at":"1"}',
      '{"text":"x","at":0}',
      '{"text":"x","at":8640000000000001}',
      '{"text":"x","at":9000000000000000}',
      '{"text":"","at":1}',
      '{"at":1}',
    ])
      await expect(openMessage(key, binding, await seal(key, context, padded(content))), content).rejects.toThrow(/Malformed/)
    await expect(openMessage(key, binding, await sealContent(key, binding, {
      text: 'x'.repeat(5001),
      at,
    } as { at: number }))).rejects.toThrow(/Malformed/)
    await expect(openMessage(key, binding, await seal(key, context, padded('[]')))).rejects.toThrow(/Malformed/)
    await expect(openMessage(key, binding, await seal(key, context, padded('not json')))).rejects.toThrow()
    await expect(openMessage(key, binding, await seal(key, context, utf8('{"text":"x","at":1}')))).rejects.toThrow(/Malformed/)
    expect(await openMessage(key, binding, await seal(key, context, padded('{"text":"ok","at":1,"later":1}')))).toEqual({ text: 'ok', at: 1 })
    const { at: last } = await openMessage(key, binding, await seal(key, context, padded('{"text":"ok","at":8640000000000000}')))
    expect(() => new Intl.DateTimeFormat('en').format(last)).not.toThrow()
  })

  it('use a key for this one message, in the documented layout', async () => {
    const sealed = await sealMessage(await master(), binding, { text: 'hello', at })
    const data = Buffer.from(sealed, 'base64url')
    expect(data[0]).toBe(1)
    const id = 'AAECAwQFBgcICQoLDA0ODw.EBESExQVFhcYGRobHB0eHw'
    const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), `messaging/v1/data-key|message|${id}`, 32))
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
    decipher.setAAD(Buffer.from(`messaging/v1/data|1|message|k7m2p9xq|${id}`))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(13, data.length - 16)),
      decipher.final(),
    ])
    const json = '{"text":"hello","at":1798848000000}'
    expect(plain).toEqual(Buffer.concat([
      Buffer.from(json),
      Buffer.from([0x80]),
      Buffer.alloc(64 - json.length - 1),
    ]))
  })
})
