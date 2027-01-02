import type { ImageType } from '../../shared/images.ts'

export interface ImageHeader {
  type: ImageType
  width: number
  height: number
}

type Bytes = Uint8Array<ArrayBuffer>

function textAt(bytes: Bytes, start: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + 4))
}

function readWebp(bytes: Bytes, view: DataView): ImageHeader | undefined {
  const type = 'image/webp'
  const chunk = textAt(bytes, 12)
  if (chunk === 'VP8X') {
    const animated = (bytes[20]! & 0x02) !== 0
    return animated
      ? undefined
      : {
          type,
          width: 1 + (view.getUint32(24, true) & 0xFFFFFF),
          height: 1 + (view.getUint32(26, true) >>> 8),
        }
  }
  if (chunk === 'VP8L') {
    const size = view.getUint32(21, true)
    return {
      type,
      width: 1 + (size & 0x3FFF),
      height: 1 + ((size >>> 14) & 0x3FFF),
    }
  }
  return chunk === 'VP8 '
    ? {
        type,
        width: view.getUint16(26, true) & 0x3FFF,
        height: view.getUint16(28, true) & 0x3FFF,
      }
    : undefined
}

function readJpeg(bytes: Bytes, view: DataView): ImageHeader | undefined {
  let offset = 2
  while (bytes[offset] === 0xFF) {
    const marker = bytes[offset + 1]!
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return {
        type: 'image/jpeg',
        width: view.getUint16(offset + 7),
        height: view.getUint16(offset + 5),
      }
    }
    offset += 2 + view.getUint16(offset + 2)
  }
  return undefined
}

export function readImageHeader(bytes: Bytes): ImageHeader | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (textAt(bytes, 0) === 'RIFF' && textAt(bytes, 8) === 'WEBP')
      return readWebp(bytes, view)
    return view.getUint16(0) === 0xFFD8
      ? readJpeg(bytes, view)
      : undefined
  }
  catch {
    return undefined
  }
}

export function checkImage(bytes: Bytes, type: ImageType, side: number): void {
  const header = readImageHeader(bytes)
  if (!header || header.type !== type || Math.min(header.width, header.height) < 1 || Math.max(header.width, header.height) > side)
    throw new TypeError('This is not an image of the expected kind')
}
