import type { ImageType } from '../../shared/images.ts'

type Bytes = Uint8Array<ArrayBuffer>

interface ImageHeader {
  type: ImageType
  width: number
  height: number
}

interface OpenedImage extends ImageHeader {
  parts: Bytes[]
}

const JPEG_FRAMES = [0xC0, 0xC1, 0xC2]
const JPEG_TABLES = [0xC4, 0xDB, 0xDD]
const JPEG_SCAN = 0xDA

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

function namedAt(bytes: Bytes, start: number, name: string): boolean {
  return [...name].every((character, index) => bytes[start + index] === character.charCodeAt(0))
}

function isNeeded(bytes: Bytes, offset: number, marker: number): boolean {
  return JPEG_TABLES.includes(marker)
    || JPEG_FRAMES.includes(marker)
    || (marker === 0xE0 && namedAt(bytes, offset + 4, 'JFIF'))
    || (marker === 0xE2 && namedAt(bytes, offset + 4, 'ICC_PROFILE'))
    || (marker === 0xEE && namedAt(bytes, offset + 4, 'Adobe'))
}

function isNote(marker: number): boolean {
  return marker === 0xFE || (marker >= 0xE0 && marker <= 0xEF)
}

function readJpeg(bytes: Bytes, view: DataView): OpenedImage | undefined {
  const kept = [
    bytes.subarray(0, 2),
  ]
  let size: { width: number, height: number } | undefined
  let offset = 2
  while (view.getUint8(offset) === 0xFF) {
    const marker = view.getUint8(offset + 1)
    const end = offset + 2 + view.getUint16(offset + 2)
    if (marker === JPEG_SCAN) {
      kept.push(bytes.subarray(offset))
      return size && { type: 'image/jpeg', ...size, parts: kept }
    }
    if (JPEG_FRAMES.includes(marker)) {
      if (size)
        return undefined
      size = {
        width: view.getUint16(offset + 7),
        height: view.getUint16(offset + 5),
      }
    }
    if (isNeeded(bytes, offset, marker))
      kept.push(bytes.subarray(offset, end))
    else if (!isNote(marker))
      return undefined
    offset = end
  }
  return undefined
}

export function readImage(bytes: Bytes): OpenedImage | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (textAt(bytes, 0) === 'RIFF' && textAt(bytes, 8) === 'WEBP') {
      const header = readWebp(bytes, view)
      return header && {
        ...header,
        parts: [bytes],
      }
    }
    return view.getUint16(0) === 0xFFD8
      ? readJpeg(bytes, view)
      : undefined
  }
  catch {
    return undefined
  }
}

export function checkImage(bytes: Bytes, type: ImageType, side: number): Bytes[] {
  const image = readImage(bytes)
  if (!image || image.type !== type || Math.min(image.width, image.height) < 1 || Math.max(image.width, image.height) > side)
    throw new TypeError('This is not an image of the expected kind')
  return image.parts
}
