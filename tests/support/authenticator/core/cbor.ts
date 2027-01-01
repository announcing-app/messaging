import type { Bytes } from './bytes.ts'
import { concat, utf8 } from './bytes.ts'

export type CborValue = number | string | Uint8Array | Map<number | string, CborValue>

function head(major: number, value: number): Bytes {
  const prefix = major << 5
  if (value < 24)
    return Uint8Array.of(prefix | value)
  if (value < 0x100)
    return Uint8Array.of(prefix | 24, value)
  if (value < 0x10000)
    return Uint8Array.of(prefix | 25, value >> 8, value & 0xFF)
  throw new RangeError('CBOR value too large for this encoder')
}

export function encodeCbor(value: CborValue): Bytes {
  if (typeof value === 'number') {
    if (!Number.isInteger(value))
      throw new TypeError('Only integers are supported')
    return value >= 0
      ? head(0, value)
      : head(1, -1 - value)
  }
  if (typeof value === 'string') {
    const bytes = utf8(value)
    return concat(head(3, bytes.length), bytes)
  }
  if (value instanceof Uint8Array)
    return concat(head(2, value.length), value)
  const parts: Bytes[] = [
    head(5, value.size),
  ]
  for (const [key, item] of value)
    parts.push(encodeCbor(key), encodeCbor(item))
  return concat(...parts)
}
