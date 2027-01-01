import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { seal, sealText, unseal, unsealText } from '../../src/client/crypto/sealed.ts'
import { SEALED_NAME_PATTERN, SEALED_PASSPHRASE_PATTERN } from '../../src/shared/api.ts'
import { fromBase64Url, toBase64Url, utf8 } from '../../src/shared/base64url.ts'

const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const context = { purpose: 'username', roomId: 'k7m2p9xq', id: 'AAECAwQFBgcICQoLDA0ODw' } as const

function master(bytes = raw): Promise<CryptoKey> {
  return importMasterKey(bytes.slice())
}

describe('sealed data', () => {
  it('opens with the same room key and context', async () => {
    const key = await master()
    const sealed = await sealText(key, context, '山田 太郎')
    expect(sealed).toMatch(SEALED_NAME_PATTERN)
    expect(await unsealText(key, context, sealed)).toBe('山田 太郎')
    expect(await sealText(key, context, '山田 太郎')).not.toBe(sealed)
    expect(await unseal(key, context, await seal(key, context, new Uint8Array(0)))).toEqual(new Uint8Array(0))
  })

  it('does not open for another purpose, room, subject or room key', async () => {
    const key = await master()
    const sealed = await sealText(key, context, 'Alice')
    await expect(unsealText(key, { ...context, purpose: 'passphrase' }, sealed)).rejects.toThrow()
    await expect(unsealText(key, { ...context, roomId: 'w3e5r7t9' }, sealed)).rejects.toThrow()
    await expect(unsealText(key, { ...context, id: 'BAECAwQFBgcICQoLDA0ODw' }, sealed)).rejects.toThrow()
    await expect(unsealText(await master(Uint8Array.from(raw, byte => byte ^ 1)), context, sealed)).rejects.toThrow()
  })

  it('does not open altered data or an unknown key version', async () => {
    const key = await master()
    const sealed = await sealText(key, context, 'Alice')
    const bytes = fromBase64Url(sealed)
    for (const index of [1, 12, 13, bytes.length - 1]) {
      const altered = bytes.slice()
      altered[index]! ^= 1
      await expect(unsealText(key, context, toBase64Url(altered)), String(index)).rejects.toThrow()
    }
    const versioned = bytes.slice()
    versioned[0] = 2
    await expect(unsealText(key, context, toBase64Url(versioned))).rejects.toThrow(/version/)
  })

  it('hides the length of a name and of a passphrase', async () => {
    const key = await master()
    const passphrase = { ...context, purpose: 'passphrase' } as const
    for (const name of [
      'A',
      '山田 太郎',
      '\u{1F600}'.repeat(40),
    ]) {
      const sealed = await sealText(key, context, name)
      expect(sealed).toMatch(SEALED_NAME_PATTERN)
      expect(await unsealText(key, context, sealed)).toBe(name)
    }
    for (const text of [
      '12345678',
      '\u{1F600}'.repeat(100),
      'trailing zero\0',
      '',
    ]) {
      const sealed = await sealText(key, passphrase, text)
      expect(sealed).toMatch(SEALED_PASSPHRASE_PATTERN)
      expect(await unsealText(key, passphrase, sealed)).toBe(text)
    }
    await expect(sealText(key, context, 'x'.repeat(161))).rejects.toThrow(RangeError)
    await expect(unsealText(key, context, await seal(key, context, utf8('Alice')))).rejects.toThrow(/Malformed/)
    await expect(unsealText(key, context, await seal(key, context, new Uint8Array(161)))).rejects.toThrow(/Malformed/)

    const data = Buffer.from(await sealText(key, context, 'Alice'), 'base64url')
    const derived = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), 'messaging/v1/data-key|username|AAECAwQFBgcICQoLDA0ODw', 32))
    const decipher = createDecipheriv('aes-256-gcm', derived, data.subarray(1, 13))
    decipher.setAAD(Buffer.from('messaging/v1/data|1|username|k7m2p9xq|AAECAwQFBgcICQoLDA0ODw'))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(13, data.length - 16)),
      decipher.final(),
    ])
    expect(plain).toEqual(Buffer.concat([
      Buffer.from('Alice'),
      Buffer.from([0x80]),
      Buffer.alloc(155),
    ]))
  })

  it('uses a key derived for the purpose and subject, in the documented layout', async () => {
    const sealed = await seal(await master(), context, utf8('Alice'))
    const data = Buffer.from(sealed, 'base64url')
    expect(data[0]).toBe(1)
    const key = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(32), 'messaging/v1/data-key|username|AAECAwQFBgcICQoLDA0ODw', 32))
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13))
    decipher.setAAD(Buffer.from('messaging/v1/data|1|username|k7m2p9xq|AAECAwQFBgcICQoLDA0ODw'))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(13, data.length - 16)),
      decipher.final(),
    ])
    expect(plain.toString('utf8')).toBe('Alice')
  })
})
