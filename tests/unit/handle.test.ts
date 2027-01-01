import { describe, expect, it } from 'vitest'
import { fromBase64Url, toBase64Url, utf8 } from '../../src/shared/base64url.ts'
import { decodeUserHandle, encodeUserHandle, isUserId, newUserId } from '../../src/shared/handle.ts'

describe('user handle', () => {
  it('makes user IDs of 128 random bits', () => {
    const ids = new Set(Array.from({ length: 50 }, newUserId))
    expect(ids.size).toBe(50)
    for (const id of ids) {
      expect(isUserId(id)).toBe(true)
      expect(fromBase64Url(id)).toHaveLength(16)
    }
  })

  it('carries only the room ID and the user ID', () => {
    const handle = encodeUserHandle({ roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw' })
    expect(new TextDecoder().decode(fromBase64Url(handle))).toBe('k7m2p9xq.AAECAwQFBgcICQoLDA0ODw')
    expect(fromBase64Url(handle).length).toBeLessThanOrEqual(64)
  })

  it('decodes from text and from bytes', () => {
    const value = { roomId: 'k7m2p9xq', userId: 'AAECAwQFBgcICQoLDA0ODw' }
    const handle = encodeUserHandle(value)
    expect(decodeUserHandle(handle)).toEqual(value)
    expect(decodeUserHandle(fromBase64Url(handle))).toEqual(value)
    expect(decodeUserHandle(fromBase64Url(handle).buffer)).toEqual(value)
  })

  it('rejects anything that is not a handle of this app', () => {
    const encode = (text: string) => toBase64Url(utf8(text))
    for (const handle of [
      '',
      '!!!',
      encode('k7m2p9xq'),
      encode('k7m2p9xq.short'),
      encode('K7M2P9XQ.AAECAwQFBgcICQoLDA0ODw'),
      encode('aabbccdd.AAECAwQFBgcICQoLDA0ODw'),
      encode('k7m2p9xq.AAECAwQFBgcICQoLDA0ODw.extra'),
      encode('k7m2p9xq.AAECAwQFBgcICQoLDA0OD/'),
      toBase64Url(Uint8Array.of(0xFF, 0xFE, 0xFD)),
    ])
      expect(decodeUserHandle(handle), handle).toBeUndefined()
  })
})

describe('base64url', () => {
  it('round-trips bytes without padding', () => {
    for (let length = 0; length < 40; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 251) & 0xFF)
      const text = toBase64Url(bytes)
      expect(text).toMatch(/^[\w-]*$/)
      expect(fromBase64Url(text)).toEqual(bytes)
    }
    expect(toBase64Url(Uint8Array.of(0xFB, 0xFF))).toBe('-_8')
    expect(toBase64Url(Uint8Array.of(1, 2, 3).buffer)).toBe('AQID')
  })

  it('rejects text outside the alphabet', () => {
    for (const text of ['+/8', 'AQID=', 'A', 'AQ ID', 'あ'])
      expect(() => fromBase64Url(text), text).toThrow()
  })
})
