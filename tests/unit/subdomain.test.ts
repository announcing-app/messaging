import { describe, expect, it } from 'vitest'
import { generateRoomId, isValidRoomId, ROOM_ID_ALPHABET } from '../../src/shared/subdomain.ts'

describe('isValidRoomId', () => {
  it('accepts well-formed ids', () => {
    for (const id of ['k7m2p9xq', 'a2b4c6d8', 'zyzyzyzy'])
      expect(isValidRoomId(id), id).toBe(true)
  })

  it('rejects ambiguous characters', () => {
    for (const id of [
      'k7m2p9x0',
      'k7m2p9xo',
      'k7m2p9x1',
      'k7m2p9xl',
      'K7m2p9xq',
      'k7m2p9x-',
    ])
      expect(isValidRoomId(id), id).toBe(false)
  })

  it('rejects repeated characters', () => {
    for (const id of ['kk7m2p9x', 'k7m2p9xx', 'k7mm2p9x'])
      expect(isValidRoomId(id), id).toBe(false)
  })

  it('rejects ascending and descending runs', () => {
    for (const id of [
      'abck7m2p',
      'k7m2pxyz',
      'k234m7p9',
      'k7cbam2p',
      'k7m432p9',
    ])
      expect(isValidRoomId(id), id).toBe(false)
  })

  it('rejects other lengths', () => {
    expect(isValidRoomId('k7m2p9x')).toBe(false)
    expect(isValidRoomId('k7m2p9xq2')).toBe(false)
    expect(isValidRoomId('')).toBe(false)
  })
})

describe('generateRoomId', () => {
  it('only produces valid ids', () => {
    for (let i = 0; i < 2000; i++) {
      const id = generateRoomId()
      expect(isValidRoomId(id), id).toBe(true)
    }
  })

  it('uses every character of the alphabet', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      for (const c of generateRoomId())
        seen.add(c)
    }
    expect([...seen].sort().join('')).toBe(ROOM_ID_ALPHABET)
  })

  it('retries until the random bytes give a valid id', () => {
    const sequences = [
      new Uint8Array(8),
      Uint8Array.of(0, 1, 2, 9, 12, 20, 25, 31),
      Uint8Array.of(9, 5, 18, 0, 20, 7, 29, 22),
    ]
    let calls = 0
    const id = generateRoomId(() => sequences[calls++]!)
    expect(calls).toBe(3)
    expect(id).toBe('b7k2n9xq')
  })
})
