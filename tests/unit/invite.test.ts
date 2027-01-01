import { Buffer } from 'node:buffer'
import { createDecipheriv, hkdfSync, pbkdf2Sync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  deriveInviteAccess,
  inviteIdOf,
  isInviteSecret,
  newInviteSecret,
  normalizePassphrase,
  PASSPHRASE_ITERATIONS,
  unwrapInvitedMasterKey,
  wrapMasterKeyForInvite,
} from '../../src/client/crypto/invite.ts'
import { toBase64Url } from '../../src/shared/base64url.ts'

const ITERATIONS = 1000
const binding = { roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw' }
const secret = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i))
const raw = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const zeros = new Uint8Array(32)

function expand(material: Uint8Array | Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', material, zeros, info, 32))
}

describe('invitation secret', () => {
  it('is 32 random bytes in the link', () => {
    const first = newInviteSecret()
    expect(first).toMatch(/^[\w-]{43}$/)
    expect(newInviteSecret()).not.toBe(first)
    expect(isInviteSecret(first)).toBe(true)
    expect(isInviteSecret(first.slice(1))).toBe(false)
    expect(isInviteSecret(`${first}=`)).toBe(false)
  })

  it('gives the server an identifier that does not reveal it', async () => {
    const id = await inviteIdOf(secret)
    expect(id).toBe(expand(Buffer.from(secret, 'base64url'), 'messaging/v1/invite-id').toString('base64url'))
    expect(id).not.toBe(secret)
    expect(await inviteIdOf(newInviteSecret())).not.toBe(id)
    await expect(inviteIdOf('short')).rejects.toThrow(/secret/)
  })
})

describe('passphrase', () => {
  it('needs 8 to 100 characters after trimming', () => {
    expect(normalizePassphrase('  open sesame  ')).toBe('open sesame')
    expect(normalizePassphrase('1234567')).toBeUndefined()
    expect(normalizePassphrase('   1234567   ')).toBeUndefined()
    expect(normalizePassphrase('12345678')).toBe('12345678')
    expect(normalizePassphrase('あいうえおかきく')).toBe('あいうえおかきく')
    expect(normalizePassphrase('𠮷'.repeat(8))).toBe('𠮷'.repeat(8))
    expect(normalizePassphrase('x'.repeat(100))).toBe('x'.repeat(100))
    expect(normalizePassphrase('x'.repeat(101))).toBeUndefined()
  })

  it('treats full-width and half-width forms as the same, but not upper and lower case', async () => {
    expect(normalizePassphrase('ＡＢＣ１２３ｱｲｳ')).toBe('ABC123アイウ')
    const half = await deriveInviteAccess(secret, 'ABC123アイウ', ITERATIONS)
    expect((await deriveInviteAccess(secret, 'ＡＢＣ１２３ｱｲｳ', ITERATIONS)).verifier).toBe(half.verifier)
    expect((await deriveInviteAccess(secret, 'abc123アイウ', ITERATIONS)).verifier).not.toBe(half.verifier)
  })

  it('is stretched 600,000 times', () => {
    expect(PASSPHRASE_ITERATIONS).toBe(600_000)
  })
})

describe('invitation access', () => {
  it('depends on both the link and the passphrase', async () => {
    const access = await deriveInviteAccess(secret, 'open sesame', ITERATIONS)
    expect(access.verifier).toMatch(/^[\w-]{43}$/)
    expect((await deriveInviteAccess(secret, 'open sesame', ITERATIONS)).verifier).toBe(access.verifier)
    expect((await deriveInviteAccess(secret, 'open sesame!', ITERATIONS)).verifier).not.toBe(access.verifier)
    expect((await deriveInviteAccess(newInviteSecret(), 'open sesame', ITERATIONS)).verifier).not.toBe(access.verifier)
    expect((await deriveInviteAccess(secret, 'open sesame', ITERATIONS + 1)).verifier).not.toBe(access.verifier)
    await expect(deriveInviteAccess(secret, 'short', ITERATIONS)).rejects.toThrow(/length/)
  })

  it('keeps the wrapping key out of reach of scripts', async () => {
    const { key } = await deriveInviteAccess(secret, 'open sesame', ITERATIONS)
    expect(key.extractable).toBe(false)
    expect(key.algorithm.name).toBe('AES-GCM')
  })

  it('wraps the master key so that only the right link and passphrase open it', async () => {
    const access = await deriveInviteAccess(secret, 'open sesame', ITERATIONS)
    const wrapped = await wrapMasterKeyForInvite(raw, access, binding)
    expect(wrapped.keyVersion).toBe(1)
    expect(wrapped.data).toMatch(/^[\w-]{80}$/)
    expect((await wrapMasterKeyForInvite(raw, access, binding)).data).not.toBe(wrapped.data)
    expect(await unwrapInvitedMasterKey(wrapped, access, binding)).toEqual(raw)

    await expect(unwrapInvitedMasterKey(wrapped, await deriveInviteAccess(secret, 'open sesame?', ITERATIONS), binding)).rejects.toThrow()
    await expect(unwrapInvitedMasterKey(wrapped, await deriveInviteAccess(newInviteSecret(), 'open sesame', ITERATIONS), binding)).rejects.toThrow()
    await expect(unwrapInvitedMasterKey(wrapped, access, { ...binding, roomId: 'w3e5r7t9' })).rejects.toThrow()
    await expect(unwrapInvitedMasterKey(wrapped, access, { ...binding, userId: 'BAECAwQFBgcICQoLDA0ODw' })).rejects.toThrow()
    await expect(unwrapInvitedMasterKey({ ...wrapped, keyVersion: 2 }, access, binding)).rejects.toThrow(/version/)
  })

  it('uses PBKDF2-SHA-256, HKDF-SHA-256 and AES-256-GCM in the documented layout', async () => {
    const access = await deriveInviteAccess(secret, 'open sesame', ITERATIONS)
    const secretBytes = Buffer.from(secret, 'base64url')
    const stretched = pbkdf2Sync('open sesame', expand(secretBytes, 'messaging/v1/invite-salt'), ITERATIONS, 32, 'sha256')
    expect(access.verifier).toBe(expand(stretched, 'messaging/v1/invite-verifier').toString('base64url'))

    const wrapped = await wrapMasterKeyForInvite(raw, access, binding)
    const data = Buffer.from(wrapped.data, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', expand(stretched, 'messaging/v1/invite-wrap'), data.subarray(0, 12))
    decipher.setAAD(Buffer.from('messaging/v1/invite-key|1|k7m2p9xq|AAECAwQFBgcICQoLDA0ODw'))
    decipher.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([
      decipher.update(data.subarray(12, data.length - 16)),
      decipher.final(),
    ])
    expect(new Uint8Array(plain)).toEqual(raw)
  })
})
