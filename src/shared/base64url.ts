export type Bytes = Uint8Array<ArrayBuffer>

const BASE64URL = /^[\w-]*$/

export function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array
    ? data
    : new Uint8Array(data)
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function fromBase64Url(text: string): Bytes {
  if (!BASE64URL.test(text) || text.length % 4 === 1)
    throw new TypeError('Not a base64url string')
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length))
}

export function randomToken(length = 32): string {
  return toBase64Url(randomBytes(length))
}

export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text) as Bytes
}
