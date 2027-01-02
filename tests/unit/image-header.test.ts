import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { checkImage, readImage } from '../../src/client/lib/image-header.ts'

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
function segment(marker: number, ...payload: (string | number[])[]): Uint8Array<ArrayBuffer> {
  const content = bytes(...payload)
  const length = content.length + 2
  return bytes([
    0xFF,
    marker,
    length >> 8,
    length & 0xFF,
  ], [
    ...content,
  ])
}

function frame(width: number, height: number, marker = 0xC2): Uint8Array<ArrayBuffer> {
  return segment(marker, [
    8,
    height >> 8,
    height & 0xFF,
    width >> 8,
    width & 0xFF,
    3,
  ])
}

const START = bytes([0xFF, 0xD8])
const TABLE = segment(0xDB, [1, 2])
const SCAN = bytes(segment(0xDA, [3]) as unknown as number[], [5, 6, 0xFF, 0, 7, 0xFF, 0xD9])

function jpeg(...parts: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  return bytes(...[START, ...parts].map(part => [
    ...part,
  ]))
}

const JPEG = jpeg(segment(0xE0, 'JFIF\0'), TABLE, segment(0xC4, [3]), frame(480, 240), SCAN)

describe('the header of an image', () => {
  it('tells its real type and size', () => {
    for (const name of ['lossy', 'lossless', 'extended'] as const)
      expect(readImage(WEBP[name]), name).toMatchObject({ type: 'image/webp', width: 480, height: 240 })
    expect(readImage(WEBP.huge)).toMatchObject({ type: 'image/webp', width: 16_777_216, height: 16_777_216 })
    expect(readImage(JPEG)).toMatchObject({ type: 'image/jpeg', width: 480, height: 240 })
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
      jpeg(frame(480, 240)),
      jpeg(SCAN),
      bytes([0xFF, 0xD8, 0xFF, 0xE0, 0, 0]),
    ])
      expect(readImage(other)).toBeUndefined()
  })

  it('has to match what the sender said, and stay within the size', () => {
    expect(() => checkImage(WEBP.lossy, 'image/webp', 480)).not.toThrow()
    expect(() => checkImage(JPEG, 'image/jpeg', 480)).not.toThrow()
    expect(() => checkImage(WEBP.lossy, 'image/jpeg', 480)).toThrow(TypeError)
    expect(() => checkImage(WEBP.lossy, 'image/webp', 479)).toThrow(TypeError)
    expect(() => checkImage(WEBP.huge, 'image/webp', 2048)).toThrow(TypeError)
    expect(() => checkImage(bytes('RIFF', size, 'WEBPVP8 ', size, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/webp', 480)).toThrow(TypeError)
  })

  it('cannot hide another size from the decoder', () => {
    const real = frame(23_000, 23_000)
    const shown = frame(16, 16)
    const hidden = segment(0xFE, [
      ...shown,
    ])
    const into = hidden.length - shown.length - 2
    for (const [trick, lead] of Object.entries({
      stuffing: [0xFF, 0x00],
      fill: [0xFF, 0xFF],
      restart: [0xFF, 0xD0],
      temporary: [0xFF, 0x01],
      reserved: [0xFF, 0x02],
      second: [0xFF, 0xD8],
    })) {
      const start = bytes(lead, [0, 2 + into])
      expect(readImage(jpeg(start, hidden, real, SCAN)), trick).toBeUndefined()
    }
    expect(readImage(jpeg(shown, real, SCAN))).toBeUndefined()
    expect(readImage(jpeg(hidden, real, SCAN))).toMatchObject({ width: 23_000, height: 23_000 })
    for (const marker of [
      0xC3,
      0xC5,
      0xC9,
      0xCB,
      0xCF,
      0xDC,
      0xF0,
    ])
      expect(readImage(jpeg(segment(marker, [1, 2]), frame(480, 240), SCAN)), marker.toString(16)).toBeUndefined()
  })

  it('leaves behind what is not needed to show a JPEG', () => {
    const color = segment(0xE2, 'ICC_PROFILE\0', [1, 1, 9])
    const adobe = segment(0xEE, 'Adobe', [0, 100])
    const cleaned = checkImage(jpeg(
      segment(0xE1, 'Exif\0\0', [1, 2]),
      segment(0xE2, 'MPF\0', [1, 2]),
      color,
      adobe,
      segment(0xFE, 'a note'),
      TABLE,
      frame(480, 240),
      SCAN,
    ), 'image/jpeg', 480)
    expect(Buffer.concat(cleaned)).toEqual(Buffer.from(jpeg(color, adobe, TABLE, frame(480, 240), SCAN)))
    expect(Buffer.concat(checkImage(JPEG, 'image/jpeg', 480))).toEqual(Buffer.from(JPEG))
    expect(Buffer.concat(checkImage(WEBP.lossy, 'image/webp', 480))).toEqual(Buffer.from(WEBP.lossy))
  })
})
