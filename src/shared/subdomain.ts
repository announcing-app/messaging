export const ROOM_ID_LENGTH = 8
export const ROOM_ID_ALPHABET = '23456789abcdefghijkmnpqrstuvwxyz'

function isRun(a: string, b: string, c: string): boolean {
  const x = a.charCodeAt(0)
  const y = b.charCodeAt(0)
  const z = c.charCodeAt(0)
  return (y - x === 1 && z - y === 1) || (x - y === 1 && y - z === 1)
}

export function isValidRoomId(id: string): boolean {
  if (id.length !== ROOM_ID_LENGTH)
    return false
  for (let i = 0; i < id.length; i++) {
    const c = id[i]!
    if (!ROOM_ID_ALPHABET.includes(c))
      return false
    if (i >= 1 && id[i - 1] === c)
      return false
    if (i >= 2 && isRun(id[i - 2]!, id[i - 1]!, c))
      return false
  }
  return true
}

export function generateRoomId(randomBytes: (length: number) => Uint8Array = defaultRandomBytes): string {
  for (;;) {
    const bytes = randomBytes(ROOM_ID_LENGTH)
    let id = ''
    for (const byte of bytes)
      id += ROOM_ID_ALPHABET[byte & 31]
    if (isValidRoomId(id))
      return id
  }
}

function defaultRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}
