import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createMasterKey, importMasterKey, PRF_SALT, unwrapMasterKey, unwrapMasterKeyBytes, wrapMasterKey } from '../../src/client/crypto/master.ts'
import { fromBase64Url, randomBytes, toBase64Url } from '../../src/shared/base64url.ts'

const binding = { roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw' }
const prf = Uint8Array.from({ length: 32 }, (_, i) => i)
const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)

async function fingerprint(master: CryptoKey): Promise<string> {
  const derived = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode('test'),
    },
    master,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt'],
  )
  return toBase64Url(await crypto.subtle.exportKey('raw', derived))
}

function flip(data: string, index: number): string {
  const bytes = fromBase64Url(data)
  bytes[index]! ^= 1
  return toBase64Url(bytes)
}

describe('master key wrapping', () => {
  it('asks the passkey for a fixed PRF input', () => {
    expect(new TextDecoder().decode(PRF_SALT)).toBe('messaging/v1/prf')
  })

  it('creates a key that the same passkey output unwraps', async () => {
    const created = await createMasterKey(prf, binding)
    expect(created.wrapped.keyVersion).toBe(1)
    expect(created.wrapped.data).toMatch(/^[\w-]{80}$/)
    const unwrapped = await unwrapMasterKey(created.wrapped, prf, binding)
    expect(await fingerprint(unwrapped)).toBe(await fingerprint(created.key))
  })

  it('makes a different key and ciphertext every time', async () => {
    const first = await createMasterKey(prf, binding)
    const second = await createMasterKey(prf, binding)
    expect(first.wrapped.data).not.toBe(second.wrapped.data)
    expect(await fingerprint(first.key)).not.toBe(await fingerprint(second.key))
    const again = await wrapMasterKey(raw, prf, binding)
    expect(again.data).not.toBe((await wrapMasterKey(raw, prf, binding)).data)
  })

  it('keeps the master key out of reach of scripts', async () => {
    const { key } = await createMasterKey(prf, binding)
    expect(key.extractable).toBe(false)
    expect(key.algorithm.name).toBe('HKDF')
    expect(key.usages).toEqual(['deriveKey'])
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    const unwrapped = await unwrapMasterKey(await wrapMasterKey(raw, prf, binding), prf, binding)
    expect(unwrapped.extractable).toBe(false)
  })

  it('hands the same master key to a second passkey', async () => {
    const created = await createMasterKey(prf, binding)
    const otherPrf = randomBytes(32)
    const bytes = await unwrapMasterKeyBytes(created.wrapped, prf, binding)
    expect(bytes).toHaveLength(32)
    const rewrapped = await wrapMasterKey(bytes, otherPrf, binding)
    expect(rewrapped.data).not.toBe(created.wrapped.data)
    expect(await fingerprint(await unwrapMasterKey(rewrapped, otherPrf, binding))).toBe(await fingerprint(created.key))
    await expect(unwrapMasterKey(rewrapped, prf, binding)).rejects.toThrow()
    await expect(unwrapMasterKeyBytes(created.wrapped, otherPrf, binding)).rejects.toThrow()
  })

  it('does not unwrap with another passkey output', async () => {
    const { wrapped } = await createMasterKey(prf, binding)
    await expect(unwrapMasterKey(wrapped, randomBytes(32), binding)).rejects.toThrow()
  })

  it('does not unwrap for another room or another user', async () => {
    const { wrapped } = await createMasterKey(prf, binding)
    await expect(unwrapMasterKey(wrapped, prf, { ...binding, roomId: 'w3e5r7t9' })).rejects.toThrow()
    await expect(unwrapMasterKey(wrapped, prf, { ...binding, userId: 'BAECAwQFBgcICQoLDA0ODw' })).rejects.toThrow()
  })

  it('does not unwrap altered data', async () => {
    const { wrapped } = await createMasterKey(prf, binding)
    for (const index of [0, 11, 12, 43, 44, 59]) {
      await expect(unwrapMasterKey({
        ...wrapped,
        data: flip(wrapped.data, index),
      }, prf, binding), String(index)).rejects.toThrow()
    }
    await expect(unwrapMasterKey({ ...wrapped, keyVersion: 2 }, prf, binding)).rejects.toThrow(/version/)
  })

  it('refuses passkey output of an unexpected length', async () => {
    await expect(createMasterKey(new Uint8Array(16), binding)).rejects.toThrow(/length/)
    await expect(createMasterKey(new Uint8Array(64), binding)).rejects.toThrow(/length/)
  })

  it('refuses secrets that were overwritten after their use', async () => {
    const zeros = new Uint8Array(32)
    await expect(wrapMasterKey(zeros, prf, binding)).rejects.toThrow(/overwritten/)
    await expect(wrapMasterKey(raw, zeros, binding)).rejects.toThrow(/overwritten/)
    await expect(createMasterKey(zeros.buffer, binding)).rejects.toThrow(/overwritten/)
    await expect(importMasterKey(zeros)).rejects.toThrow(/overwritten/)
  })

  it('uses HKDF-SHA-256 and AES-256-GCM in the documented layout', async () => {
    const wrapped = await wrapMasterKey(raw, prf, binding)
    const data = Buffer.from(wrapped.data, 'base64url')
    const key = Buffer.from(hkdfSync('sha256', prf, new Uint8Array(32), 'messaging/v1/member-wrap', 32))
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAAD(Buffer.from('messaging/v1/master-key|1|k7m2p9xq|AAECAwQFBgcICQoLDA0ODw'))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(12, data.length - 16)),
      decipher.final(),
    ])
    expect(new Uint8Array(plain)).toEqual(raw)
  })

  it('still unwraps a key wrapped by the first released format', async () => {
    const wrapped = {
      keyVersion: 1,
      data: 'aZOQwO3Phmd3j4_plZs--BjiQzRRr83VDu3zzE24WrTN3qMpGUWBc8diTF-vMoD_Uyf1SOCUDxSzSyYY',
    }
    const key = await unwrapMasterKey(wrapped, prf, binding)
    expect(await fingerprint(key)).toBe('Cmj1cOvJtkIFjH9zu6WYPZOY21ryg97qo0NYJ2t8UJU')
  })
})
