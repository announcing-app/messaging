import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { checkImage, readImageHeader } from '../../src/client/lib/image-header.ts'

function bytes(...parts: (string | number[])[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.concat(parts.map(part => typeof part === 'string'
    ? Buffer.from(part, 'latin1')
    : Buffer.from(part))))
}

const size = [0, 0, 0, 0]
const WEBP = {
  lossy: bytes('RIFF', size, 'WEBPVP8 ', size, [
    0x10,
    0,
    0,
    0x9D,
    0x01,
    0x2A,
    0xE0,
    0x01,
    0xF0,
    0x00,
  ]),
  lossless: bytes('RIFF', size, 'WEBPVP8L', size, [0x2F, 0xDF, 0xC1, 0x3B, 0x00]),
  extended: bytes('RIFF', size, 'WEBPVP8X', size, [0, 0, 0, 0, 0xDF, 0x01, 0, 0xEF, 0, 0]),
  animated: bytes('RIFF', size, 'WEBPVP8X', size, [
    0x02,
    0,
    0,
    0,
    0xDF,
    0x01,
    0,
    0xEF,
    0,
    0,
  ]),
  huge: bytes('RIFF', size, 'WEBPVP8X', size, [
    0,
    0,
    0,
    0,
    0xFF,
    0xFF,
    0xFF,
    0xFF,
    0xFF,
    0xFF,
  ]),
}
const JPEG = bytes([
  0xFF,
  0xD8,
  0xFF,
  0xE0,
  0,
  4,
  1,
  2,
  0xFF,
  0xC4,
  0,
  2,
  0xFF,
  0xC2,
  0,
  17,
  8,
  0,
  240,
  1,
  224,
  3,
])

describe('the header of an image', () => {
  it('tells its real type and size', () => {
    for (const name of ['lossy', 'lossless', 'extended'] as const)
      expect(readImageHeader(WEBP[name]), name).toEqual({ type: 'image/webp', width: 480, height: 240 })
    expect(readImageHeader(WEBP.huge)).toEqual({ type: 'image/webp', width: 16_777_216, height: 16_777_216 })
    expect(readImageHeader(JPEG)).toEqual({ type: 'image/jpeg', width: 480, height: 240 })
  })

  it('is not found in anything else, or in a part of it', () => {
    for (const other of [
      bytes('\x89PNG\r\n\x1A\n', size, 'IHDR', [0, 0, 1, 224, 0, 0, 0, 240]),
      bytes('GIF89a', [224, 1, 240, 0]),
      bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      bytes(''),
      WEBP.animated,
      WEBP.lossy.slice(0, 20),
      JPEG.slice(0, 14),
      bytes([0xFF, 0xD8, 0xFF, 0xE0, 0, 0]),
    ])
      expect(readImageHeader(other)).toBeUndefined()
  })

  it('has to match what the sender said, and stay within the size', () => {
    expect(() => checkImage(WEBP.lossy, 'image/webp', 480)).not.toThrow()
    expect(() => checkImage(JPEG, 'image/jpeg', 480)).not.toThrow()
    expect(() => checkImage(WEBP.lossy, 'image/jpeg', 480)).toThrow(TypeError)
    expect(() => checkImage(WEBP.lossy, 'image/webp', 479)).toThrow(TypeError)
    expect(() => checkImage(WEBP.huge, 'image/webp', 2048)).toThrow(TypeError)
    expect(() => checkImage(bytes('RIFF', size, 'WEBPVP8 ', size, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/webp', 480)).toThrow(TypeError)
  })
})
